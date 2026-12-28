import { createHash } from "crypto";
import { prisma } from "@workspace/db-prisma";
import { extractPolicyFields } from "./policyExtractor";
import { callGeminiChat } from "../geminiText";
import { extractJsonObject } from "../../lib/extractJson";
import { verifyQuotation, normalizeText } from "../documents/sourceVerifier";
import type { FilePages } from "../documents/factExtractor";
import type { ExtractedPage } from "../documents/documentExtractor";
import { logger } from "../../lib/logger";

const BATCH_SIZE = 8;
const MAX_CLAUSES_PER_BATCH = 60;

export interface ExtractedPolicyClause {
  clauseNumber: string | null;
  title: string;
  quote: string;
  summary: string;
  page: number | null;
  category: string | null;
}

const CLAUSE_CATEGORIES = [
  "coverage",
  "exclusion",
  "waiting_period",
  "sub_limit",
  "deductible",
  "co_payment",
  "claim_conditions",
  "deadlines",
  "other",
] as const;

function clauseDedupeKey(policyId: string, fileId: string, clause: ExtractedPolicyClause): string {
  const basis = normalizeText(clause.quote || `${clause.clauseNumber ?? ""}|${clause.title}`);
  return createHash("sha256")
    .update([policyId, fileId, basis].join("|"))
    .digest("hex");
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

function parseClauses(raw: unknown): ExtractedPolicyClause[] {
  if (typeof raw !== "object" || raw === null) return [];
  const list = (raw as Record<string, unknown>).clauses;
  if (!Array.isArray(list)) return [];
  const out: ExtractedPolicyClause[] = [];
  for (const item of list.slice(0, MAX_CLAUSES_PER_BATCH)) {
    if (typeof item !== "object" || item === null) continue;
    const c = item as Record<string, unknown>;
    const quote = str(c.quote) ?? str(c.clauseText) ?? str(c.text);
    const title = str(c.title) ?? str(c.clauseNumber) ?? "Untitled clause";
    if (!quote) continue;
    out.push({
      clauseNumber: str(c.clauseNumber) ?? str(c.number),
      title,
      quote,
      summary: str(c.summary) ?? "",
      page: typeof c.page === "number" && Number.isFinite(c.page) ? c.page : null,
      category: str(c.category) ?? null,
    });
  }
  return out;
}

async function extractClausesWithGemini(
  filename: string,
  batch: ExtractedPage[],
): Promise<ExtractedPolicyClause[]> {
  const doc = batch
    .map((p) => `PAGE ${p.pageNumber}:\n${p.text}`)
    .join("\n\n");
  const result = await callGeminiChat({
    purpose: "policy_clause_extraction",
    jsonResponse: true,
    maxTokens: 8192,
    temperature: 0.1,
    messages: [
      {
        role: "system",
        content:
          "You extract structured clauses from insurance policy documents. " +
          "Return JSON only.",
      },
      {
        role: "user",
        content:
          `FILE: ${filename}\n\n${doc}\n\n` +
          "Analyze the supplied insurance policy pages.\n" +
          "Extract only clauses that actually exist in the document.\n" +
          "For every clause return:\n" +
          "- clauseNumber: the clause/section number if present, else null\n" +
          "- title: short clause title\n" +
          "- quote: the exact supporting quotation copied verbatim from the page text\n" +
          "- summary: plain-language summary of the clause\n" +
          "- page: the PAGE number the quote appears on\n" +
          "- category: one of coverage, exclusion, waiting_period, sub_limit, deductible, co_payment, claim_conditions, deadlines, other\n" +
          "Cover at least: coverage, exclusions, waiting periods, sub-limits, deductibles, co-payments, claim conditions and deadlines.\n" +
          "Never invent quotations, amounts, exclusions, coverage limits or waiting periods.\n" +
          "If a value is unavailable, return null.\n" +
          'Respond with {"clauses": [...]}.',
      },
    ],
  });
  if (result.finishReason === "length") {
    logger.warn({ purpose: "policy_clause_extraction" }, "gemini: clause extraction truncated");
  }
  return parseClauses(extractJsonObject(result.text));
}

/**
 * Index policy clauses from an uploaded policy document into PolicyClause rows.
 * Uses Gemini for clause extraction, verifies every quote against the extracted
 * page text, and deduplicates on (policyId, fileId, normalized quote) so
 * re-indexing is idempotent and never deletes reviewed clauses.
 */
export async function indexPolicyDocument(policyId: string, fileId: string) {
  const file = await prisma.contactFile.findUnique({ where: { id: fileId } });
  if (!file) return { clauses: 0, verified: 0, unverified: 0, fields: null };

  const pages = await prisma.documentPage.findMany({
    where: { fileId },
    orderBy: { pageNumber: "asc" },
  });
  const extractedPages: ExtractedPage[] = pages.map((p) => ({
    pageNumber: p.pageNumber,
    text: p.textContent,
    method: p.extractionMethod as ExtractedPage["method"],
    confidence: p.confidence ?? undefined,
  }));
  const filePages: FilePages[] = [{
    fileId,
    filename: file.filename,
    pages: extractedPages,
  }];

  // Deterministic field extraction fills gaps on the policy record.
  const fields = extractPolicyFields(filePages);
  const updates: Record<string, unknown> = {};
  if (fields.policyNumber) updates.policyNumber = fields.policyNumber;
  if (fields.effectiveFrom) updates.effectiveFrom = new Date(fields.effectiveFrom);
  if (fields.effectiveTo) updates.effectiveTo = new Date(fields.effectiveTo);
  if (fields.sumInsured) updates.sumInsured = fields.sumInsured;
  if (fields.policyholderName) updates.policyholderName = fields.policyholderName;
  if (fields.coverageHints.length > 0) {
    const policy = await prisma.insurancePolicy.findUnique({ where: { id: policyId } });
    const prev = (policy?.coverageSummary ?? {}) as Record<string, unknown>;
    updates.coverageSummary = { ...prev, hints: fields.coverageHints };
  }
  if (Object.keys(updates).length > 0) {
    await prisma.insurancePolicy.update({ where: { id: policyId }, data: updates });
  }

  const nonEmpty = extractedPages.filter((p) => p.text.trim());
  const stats = { clauses: 0, verified: 0, unverified: 0, skipped: 0 };
  const seen = new Set<string>();

  for (let i = 0; i < nonEmpty.length; i += BATCH_SIZE) {
    const batch = nonEmpty.slice(i, i + BATCH_SIZE);
    let clauses: ExtractedPolicyClause[] = [];
    try {
      clauses = await extractClausesWithGemini(file.filename, batch);
    } catch (err) {
      logger.warn({ err: (err as Error).message, policyId, fileId }, "policy clause extraction batch failed");
      continue;
    }

    for (const clause of clauses) {
      const dedupeKey = clauseDedupeKey(policyId, fileId, clause);
      if (seen.has(dedupeKey)) { stats.skipped++; continue; }
      seen.add(dedupeKey);

      // Verify the quote against ALL extracted pages of this file (the model's
      // page hint is a hint; the verified page wins).
      const verification = verifyQuotation(clause.quote, extractedPages);
      const verificationStatus = !verification.found
        ? "unverified"
        : verification.method === "ocr"
          ? "ocr_matched"
          : "verified";
      if (verificationStatus === "unverified") stats.unverified++;
      else stats.verified++;

      try {
        await prisma.policyClause.upsert({
          where: { dedupeKey },
          create: {
            policyId,
            sourceFileId: fileId,
            clauseNumber: clause.clauseNumber,
            title: clause.title.slice(0, 500),
            category: clause.category && CLAUSE_CATEGORIES.includes(clause.category as (typeof CLAUSE_CATEGORIES)[number]) ? clause.category : null,
            clauseText: clause.quote,
            aiSummary: clause.summary || null,
            pageNumber: verification.found ? verification.pageNumber : clause.page,
            sourceQuote: clause.quote,
            verificationStatus,
            dedupeKey,
          },
          // Never downgrade a reviewed/verified clause on re-index.
          update: {
            aiSummary: clause.summary || undefined,
            ...(verificationStatus !== "unverified" ? { verificationStatus } : {}),
            ...(verification.found && verification.pageNumber != null ? { pageNumber: verification.pageNumber } : {}),
          },
        });
        stats.clauses++;
      } catch (err) {
        logger.warn({ err: (err as Error).message, policyId, fileId }, "policy clause upsert failed");
        stats.skipped++;
      }
    }
  }

  return { ...stats, fields };
}
