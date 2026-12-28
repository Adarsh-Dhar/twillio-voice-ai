import { prisma } from "@workspace/db-prisma";
import type { ClaimAnalysis } from "../claimmate";
import { verifyQuotation } from "./sourceVerifier";
import type { FilePages } from "./factExtractor";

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

/**
 * Persists policy clauses against the claim's InsurancePolicy.
 * Clauses are only stored when the claim is linked to a policy; their quotes are
 * verified against extracted page text. Re-analysis replaces unverified AI clauses
 * but keeps user-verified ones.
 */
export async function persistPolicyClauses(opts: {
  claimId: string;
  policyId: string | null;
  analysis: ClaimAnalysis;
  files: FilePages[];
}): Promise<{ created: number; verified: number; skipped: number }> {
  if (!opts.policyId) return { created: 0, verified: 0, skipped: (opts.analysis.clauses ?? []).length };

  // Replace previous unverified AI clauses sourced from this claim's files only —
  // a policy can be shared by multiple claims, so never touch other claims' clauses.
  const fileIds = opts.files.map((f) => f.fileId);
  if (fileIds.length > 0) {
    await prisma.policyClause.deleteMany({
      where: {
        policyId: opts.policyId,
        verificationStatus: { not: "verified" },
        sourceFileId: { in: fileIds },
      },
    });
  }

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

    // Avoid duplicating a clause already stored for this policy.
    const dupe = await prisma.policyClause.findFirst({
      where: { policyId: opts.policyId, clauseText: quote.slice(0, 10000) },
      select: { id: true },
    });
    if (dupe) { skipped++; continue; }

    await prisma.policyClause.create({
      data: {
        policyId: opts.policyId,
        sourceFileId,
        clauseNumber: null,
        title: meaning ? meaning.slice(0, 200) : null,
        clauseText: quote.slice(0, 10000),
        aiSummary: meaning?.slice(0, 5000) ?? null,
        pageNumber,
        sourceQuote: quote.slice(0, 2000),
        verificationStatus,
      },
    });
    created++;
  }
  return { created, verified, skipped };
}
