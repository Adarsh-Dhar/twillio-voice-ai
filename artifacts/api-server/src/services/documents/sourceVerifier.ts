import type { ExtractedPage } from "./documentExtractor";

export function normalizeText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .trim()
    .toLowerCase();
}

export interface QuoteVerification {
  found: boolean;
  pageNumber: number | null;
  method: ExtractedPage["method"] | null;
  /** True only for exact (normalized) matches against extracted page text. */
  exact: boolean;
}

/** Verifies a quotation against independently extracted page text. Never fuzzy-matches. */
export function verifyQuotation(quote: string, pages: ExtractedPage[]): QuoteVerification {
  const normalized = normalizeText(quote);
  if (!normalized) return { found: false, pageNumber: null, method: null, exact: false };
  for (const page of pages) {
    if (!page.text.trim()) continue;
    if (normalizeText(page.text).includes(normalized)) {
      return { found: true, pageNumber: page.pageNumber, method: page.method, exact: true };
    }
  }
  return { found: false, pageNumber: null, method: null, exact: false };
}
