import { prisma } from "@workspace/db-prisma";
import type { ClaimAnalysis } from "../claimmate";
import { verifyQuotation } from "./sourceVerifier";
import type { ExtractedPage } from "./documentExtractor";

export interface RawFact {
  key?: unknown;
  value?: unknown;
  file?: unknown;
  page?: unknown;
  quote?: unknown;
  confidence?: unknown;
}

export interface FilePages {
  fileId: string;
  filename: string;
  pages: ExtractedPage[];
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/**
 * Persists AI-extracted fact candidates as ExtractedFact rows.
 * Each fact's quote is verified against independently extracted page text;
 * facts that cannot be tied to a claim document are skipped (fileId is required).
 */
export async function persistExtractedFacts(opts: {
  claimId: string;
  analysis: ClaimAnalysis & { facts?: RawFact[] };
  files: FilePages[];
}): Promise<{ created: number; verified: number; skipped: number }> {
  const facts = Array.isArray(opts.analysis.facts) ? opts.analysis.facts : [];
  let created = 0;
  let verified = 0;
  let skipped = 0;

  for (const raw of facts.slice(0, 100)) {
    const key = str(raw?.key);
    if (!key) { skipped++; continue; }
    const fileName = str(raw?.file);
    const quote = str(raw?.quote);

    // Resolve the source file: explicit filename first, then any file containing the quote.
    let fileEntry = fileName
      ? opts.files.find((f) => f.filename === fileName)
      : undefined;
    let verificationStatus = "unverified";
    let sourcePage: number | null = num(raw?.page);

    if (quote) {
      const candidates = fileEntry ? [fileEntry] : opts.files;
      for (const candidate of candidates) {
        const v = verifyQuotation(quote, candidate.pages);
        if (v.found) {
          fileEntry = candidate;
          verificationStatus = "verified";
          sourcePage = v.pageNumber ?? sourcePage;
          verified++;
          break;
        }
      }
    }

    if (!fileEntry) { skipped++; continue; }

    const value = raw?.value;
    await prisma.extractedFact.create({
      data: {
        claimId: opts.claimId,
        fileId: fileEntry.fileId,
        factKey: key.slice(0, 200),
        value: (value ?? null) as object,
        normalizedValue: typeof value === "string" ? value.slice(0, 500) : value != null ? String(value).slice(0, 500) : null,
        sourcePage,
        sourceQuote: quote?.slice(0, 2000) ?? null,
        confidence: num(raw?.confidence),
        verificationStatus,
      },
    });
    created++;
  }
  return { created, verified, skipped };
}
