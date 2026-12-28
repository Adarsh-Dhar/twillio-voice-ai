import { createHash } from "crypto";
import { prisma } from "@workspace/db-prisma";
import type { ClaimAnalysis } from "../claimmate";
import { verifyQuotation, normalizeText } from "./sourceVerifier";
import type { FilePages } from "./factExtractor";
import { logger } from "../../lib/logger";

export interface RawClause {
  file?: unknown;
  quote?: unknown;
  meaning?: unknown;
  page?: unknown;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

function clauseDedupeKey(policyId: string, fileId: string | null, quote: string): string {
  return createHash("sha256")
    .update([policyId, fileId ?? "", normalizeText(quote)].join("|"))
    .digest("hex");
}

/**
 * Persists policy clauses against the claim's InsurancePolicy.
 * Clauses are only stored when the claim is linked to a policy; their quotes are
 * verified against extracted page text. Re-analysis upserts unverified AI clauses
 * by dedupeKey and never deletes or downgrades verified/user-reviewed clauses.
 */
export async function persistPolicyClauses(opts: {
  claimId: string;
  policyId: string | null;
  analysis: ClaimAnalysis;
  files: FilePages[];
}): Promise<{ created: number; verified: number; skipped: number }> {
  if (!opts.policyId) return { created: 0, verified: 0, skipped: (opts.analysis.clauses ?? []).length };

  let created = 0;
  let verified = 0;
  let skipped = 0;

  for (const raw of (opts.analysis.clauses ?? []).slice(0, 100)) {
    const quote = str((raw as RawClause)?.quote);
    const meaning = str((raw as RawClause)?.meaning);
    if (!quote) { skipped++; continue; }
    const clause = raw as RawClause;
    const fileName = str(clause.file);
    const fileEntry = fileName ? opts.files.find((f) => f.filename === fileName) : opts.files[0];

    let verificationStatus = "unverified";
    let pageNumber = num(clause.page);
    let sourceFileId: string | null = null;
    if (fileEntry) {
      const v = verifyQuotation(quote, fileEntry.pages);
      sourceFileId = fileEntry.fileId;
      if (v.found) {
        verificationStatus = "verified";
        pageNumber = v.pageNumber ?? pageNumber;
        verified++;
      }
    }

    const dedupeKey = clauseDedupeKey(opts.policyId, sourceFileId, quote);

    try {
      await prisma.policyClause.upsert({
        where: { dedupeKey },
        create: {
          policyId: opts.policyId,
          sourceFileId,
          clauseNumber: null,
          title: meaning ? meaning.slice(0, 200) : null,
          clauseText: quote.slice(0, 10000),
          aiSummary: meaning?.slice(0, 5000) ?? null,
          pageNumber,
          sourceQuote: quote.slice(0, 2000),
          verificationStatus,
          dedupeKey,
        },
        // Refresh unverified candidates; never downgrade verified/reviewed rows.
        update: {
          aiSummary: meaning?.slice(0, 5000) ?? undefined,
          ...(verificationStatus === "verified" ? { verificationStatus, pageNumber } : {}),
        },
      });
      created++;
    } catch (err) {
      logger.warn({ err: (err as Error).message, policyId: opts.policyId }, "policy clause upsert failed");
      skipped++;
    }
  }
  return { created, verified, skipped };
}
