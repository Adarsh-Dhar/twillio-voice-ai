import { prisma } from "@workspace/db-prisma";
import { callGeminiChat } from "../geminiText";
import { extractJsonObject } from "../../lib/extractJson";
import { verifyQuotation } from "../documents/sourceVerifier";
import { logger } from "../../lib/logger";

const BATCH_SIZE = 10;
const MAX_CLAUSES_PER_BATCH = 80;
const RULE_TYPES = [
  "coverage", "exclusion", "waiting_period", "sub_limit",
  "deductible", "co_payment", "deadline", "condition", "other",
] as const;
const OUTCOMES = ["covered", "excluded", "conditional", "limit_applies", "unknown"] as const;

export interface ExtractedCoverageRule {
  clauseRef: string | null;
  ruleType: string;
  outcome: string;
  condition: Record<string, unknown> | null;
  amountLimit: number | null;
  percentageLimit: number | null;
  currency: string | null;
  applicability: string | null;
  quote: string;
  page: number | null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}
function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const n = Number(v.replace(/[,%\s]/g, ""));
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function parseRules(raw: unknown): ExtractedCoverageRule[] {
  if (typeof raw !== "object" || raw === null) return [];
  const list = (raw as Record<string, unknown>).rules;
  if (!Array.isArray(list)) return [];
  const out: ExtractedCoverageRule[] = [];
  for (const item of list.slice(0, MAX_CLAUSES_PER_BATCH)) {
    if (typeof item !== "object" || item === null) continue;
    const r = item as Record<string, unknown>;
    const quote = str(r.quote) ?? str(r.clauseText);
    if (!quote) continue;
    const ruleType = str(r.ruleType);
    const outcome = str(r.outcome);
    out.push({
      clauseRef: str(r.clauseRef) ?? str(r.clauseNumber),
      ruleType: ruleType && (RULE_TYPES as readonly string[]).includes(ruleType) ? ruleType : "other",
      outcome: outcome && (OUTCOMES as readonly string[]).includes(outcome) ? outcome : "unknown",
      condition: typeof r.condition === "object" && r.condition !== null ? (r.condition as Record<string, unknown>) : null,
      amountLimit: num(r.amountLimit),
      percentageLimit: num(r.percentageLimit),
      currency: str(r.currency),
      applicability: str(r.applicability) ?? str(r.description),
      quote,
      page: typeof r.page === "number" && Number.isFinite(r.page) ? r.page : null,
    });
  }
  return out;
}

async function extractRulesWithGemini(
  filename: string,
  batch: { pageNumber: number; text: string }[],
): Promise<ExtractedCoverageRule[]> {
  const doc = batch.map((p) => `PAGE ${p.pageNumber}:\n${p.text}`).join("\n\n");
  const result = await callGeminiChat({
    purpose: "coverage_rule_extraction",
    jsonResponse: true,
    maxTokens: 8192,
    temperature: 0.1,
    messages: [
      { role: "system", content: "You extract structured coverage rules from insurance policy documents. Return JSON only." },
      {
        role: "user",
        content:
          `FILE: ${filename}\n\n${doc}\n\n` +
          "Extract every coverage rule, exclusion, waiting period, sub-limit, deductible, co-payment, deadline and conditional clause.\n" +
          "For each rule return:\n" +
          "- clauseRef: clause/section number if present, else null\n" +
          "- ruleType: one of coverage, exclusion, waiting_period, sub_limit, deductible, co_payment, deadline, condition, other\n" +
          "- outcome: one of covered, excluded, conditional, limit_applies, unknown\n" +
          "- condition: object with extracted conditions e.g. {\"treatment\":\"...\",\"minHospitalizationDays\":3,\"waitingPeriodDays\":24,\"appliesTo\":\"pre_existing\"} or null\n" +
          "- amountLimit: numeric limit amount or null\n" +
          "- percentageLimit: numeric percentage (0-100) or null\n" +
          "- currency: ISO code or null\n" +
          "- applicability: plain-language description of when the rule applies\n" +
          "- quote: the EXACT supporting quotation copied verbatim\n" +
          "- page: page number the quote appears on\n" +
          "Never invent quotations, amounts, percentages or conditions.\n" +
          'Respond with {"rules": [...]}.',
      },
    ],
  });
  if (result.finishReason === "length") {
    logger.warn({ purpose: "coverage_rule_extraction" }, "gemini: rule extraction truncated");
  }
  return parseRules(extractJsonObject(result.text));
}

/** Quote prefix used for idempotent re-extraction. */
function ruleFingerprint(ruleType: string, quote: string): string {
  return `${ruleType}|${quote.replace(/\s+/g, " ").trim().slice(0, 200).toLowerCase()}`;
}

/**
 * Extract structured CoverageRule rows for a policy version.
 * Gemini proposes candidate rules; every rule keeps its verbatim quote and is
 * verified against extracted page text. Unverified rules are kept but flagged.
 */
export async function extractCoverageRules(versionId: string): Promise<{ created: number; verified: number; unverified: number }> {
  const version = await prisma.policyVersion.findUnique({
    where: { id: versionId },
    include: { document: { select: { id: true, filename: true } } },
  });
  if (!version) return { created: 0, verified: 0, unverified: 0 };

  let fileId = version.documentId;
  if (!fileId) {
    const file = await prisma.contactFile.findFirst({
      where: { policyId: version.policyId },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    fileId = file?.id ?? null;
  }
  if (!fileId) return { created: 0, verified: 0, unverified: 0 };

  const pages = await prisma.documentPage.findMany({ where: { fileId }, orderBy: { pageNumber: "asc" } });
  const extractedPages = pages.map((p) => ({
    pageNumber: p.pageNumber,
    text: p.textContent,
    method: p.extractionMethod as import("../documents/documentExtractor").ExtractedPage["method"],
    confidence: p.confidence ?? undefined,
  }));
  const nonEmpty = extractedPages.filter((p) => p.text.trim());
  const filename = version.document?.filename ?? "policy";

  // Map clauseRef -> PolicyClause id for this policy's clauses.
  const clauses = await prisma.policyClause.findMany({ where: { policyId: version.policyId } });
  const clauseByRef = new Map<string, string>();
  for (const c of clauses) {
    if (c.clauseNumber) clauseByRef.set(c.clauseNumber.trim().toLowerCase(), c.id);
    if (c.title) clauseByRef.set(c.title.trim().toLowerCase(), c.id);
  }

  // Idempotency: skip rules already stored for this version (same type + quote).
  const existing = await prisma.coverageRule.findMany({
    where: { policyVersionId: versionId },
    select: { ruleType: true, sourceReferences: true },
  });
  const existingKeys = new Set<string>();
  for (const r of existing) {
    const refs = Array.isArray(r.sourceReferences) ? (r.sourceReferences as { quote?: string }[]) : [];
    for (const ref of refs) {
      if (ref?.quote) existingKeys.add(ruleFingerprint(r.ruleType, ref.quote));
    }
  }

  const stats = { created: 0, verified: 0, unverified: 0 };
  const seen = new Set<string>();

  for (let i = 0; i < nonEmpty.length; i += BATCH_SIZE) {
    const batch = nonEmpty.slice(i, i + BATCH_SIZE);
    let rules: ExtractedCoverageRule[] = [];
    try {
      rules = await extractRulesWithGemini(filename, batch.map((p) => ({ pageNumber: p.pageNumber, text: p.text })));
    } catch (err) {
      logger.warn({ err: (err as Error).message, versionId }, "coverage rule extraction batch failed");
      continue;
    }

    for (const rule of rules) {
      const fp = ruleFingerprint(rule.ruleType, rule.quote);
      if (seen.has(fp) || existingKeys.has(fp)) continue;
      seen.add(fp);
      const verification = verifyQuotation(rule.quote, extractedPages);
      const verificationStatus = !verification.found
        ? "unverified"
        : verification.method === "ocr"
          ? "ocr_matched"
          : "verified";
      if (verificationStatus === "unverified") stats.unverified++;
      else stats.verified++;

      const clauseId = rule.clauseRef ? clauseByRef.get(rule.clauseRef.toLowerCase()) ?? null : null;
      const sourceReferences = [{
        documentId: fileId,
        page: verification.found ? verification.pageNumber : rule.page,
        clause: rule.clauseRef,
        quote: rule.quote.slice(0, 1000),
        verificationStatus,
      }];

      try {
        await prisma.coverageRule.create({
          data: {
            policyVersionId: versionId,
            clauseId,
            ruleType: rule.ruleType,
            condition: rule.condition ? (rule.condition as object) : undefined,
            outcome: rule.outcome,
            amountLimit: rule.amountLimit,
            percentageLimit: rule.percentageLimit,
            currency: rule.currency ?? "INR",
            applicability: rule.applicability?.slice(0, 4000) ?? null,
            sourceReferences: sourceReferences as object,
            verificationStatus,
          },
        });
        stats.created++;
      } catch (err) {
        logger.warn({ err: (err as Error).message, versionId }, "coverage rule create failed");
      }
    }
  }

  return stats;
}
