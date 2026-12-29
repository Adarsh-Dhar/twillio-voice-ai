/**
 * Validates an AI-extracted appeal deadline before it is stored on a dispute.
 *
 * A deadline is AUTHORITATIVE (written to `deadlineAt`) only when its verbatim
 * quote is found on a page of the selected source document. A plausible but
 * unverifiable date is returned as `suggestedDeadlineAt` — never as
 * `deadlineAt` — so the policyholder must confirm it explicitly.
 */

export interface DeadlineSourcePage {
  documentId: string;
  pageNumber: number;
  text: string;
}

export interface AppealDeadlineCandidate {
  /** ISO-8601 date string extracted by the model. */
  raw: string | null | undefined;
  /** Verbatim quote from the source documents stating the deadline. */
  quote?: string | null;
  /** Legacy: the whole document text the quote must appear in. */
  sourceText?: string | null;
  /** Page-level source text — preferred over sourceText when provided. */
  sourcePages?: DeadlineSourcePage[] | null;
  now?: Date;
}

export interface AppealDeadlineVerdict {
  /** Authoritative deadline — set ONLY for source-verified dates. */
  deadlineAt: Date | null;
  /** Plausible but unverified date — requires explicit user confirmation. */
  suggestedDeadlineAt: Date | null;
  /** True when `deadlineAt` may be stored on the dispute. */
  accepted: boolean;
  /** True when the supporting quote was found verbatim on a source page. */
  verified: boolean;
  sourceDocumentId: string | null;
  sourcePage: number | null;
  sourceQuote: string | null;
  reason?: string;
}

const MAX_FUTURE_MS = 10 * 366 * 24 * 3600_000; // ~10 years
const MAX_PAST_MS = 400 * 24 * 3600_000; // ~13 months — lapsed windows still matter
const MAX_UNVERIFIED_FUTURE_MS = 2 * 366 * 24 * 3600_000;

function normalize(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

export function quoteFoundInSource(quote: string, sourceText: string): boolean {
  const q = normalize(quote);
  if (q.length < 10) return false;
  return normalize(sourceText).includes(q);
}

/** Finds the first source page containing the quote verbatim (normalized). */
export function findQuotePage(
  quote: string,
  pages: DeadlineSourcePage[],
): DeadlineSourcePage | null {
  const q = normalize(quote);
  if (q.length < 10) return null;
  for (const page of pages) {
    if (normalize(page.text).includes(q)) return page;
  }
  return null;
}

export function validateAppealDeadline(candidate: AppealDeadlineCandidate): AppealDeadlineVerdict {
  const now = candidate.now ?? new Date();
  const reject = (reason: string): AppealDeadlineVerdict => ({
    deadlineAt: null,
    suggestedDeadlineAt: null,
    accepted: false,
    verified: false,
    sourceDocumentId: null,
    sourcePage: null,
    sourceQuote: null,
    reason,
  });

  const raw = candidate.raw?.trim();
  if (!raw) return reject("no deadline extracted");

  const deadline = new Date(raw);
  if (Number.isNaN(deadline.getTime())) return reject("unparseable date");
  const delta = deadline.getTime() - now.getTime();
  if (delta > MAX_FUTURE_MS || delta < -MAX_PAST_MS) return reject("date outside plausible appeal window");

  const quote = candidate.quote?.trim() ?? "";
  const pages = Array.isArray(candidate.sourcePages) ? candidate.sourcePages : null;

  // Page-level verification against the selected source document.
  if (pages) {
    const hit = quote ? findQuotePage(quote, pages) : null;
    if (hit) {
      return {
        deadlineAt: deadline,
        suggestedDeadlineAt: null,
        accepted: true,
        verified: true,
        sourceDocumentId: hit.documentId,
        sourcePage: hit.pageNumber,
        sourceQuote: quote,
      };
    }
    // Pages were supplied but the quote is not on any of them — fall through
    // to suggestion handling below.
  } else {
    // Legacy path: whole-text verification (used when page structure is absent).
    const sourceText = candidate.sourceText ?? "";
    const verified = quote.length > 0 && sourceText.length > 0 && quoteFoundInSource(quote, sourceText);
    if (verified) {
      return {
        deadlineAt: deadline,
        suggestedDeadlineAt: null,
        accepted: true,
        verified: true,
        sourceDocumentId: null,
        sourcePage: null,
        sourceQuote: quote,
      };
    }
  }

  // Unverified: only a plausible FUTURE date may become a suggestion. A past
  // or far-future unverified date is dropped entirely.
  if (delta >= 0 && delta <= MAX_UNVERIFIED_FUTURE_MS) {
    return {
      deadlineAt: null,
      suggestedDeadlineAt: deadline,
      accepted: false,
      verified: false,
      sourceDocumentId: null,
      sourcePage: null,
      sourceQuote: quote || null,
      reason: quote ? "quote not found verbatim on the source document" : "no supporting quote extracted",
    };
  }
  return reject(delta < 0 ? "past deadline without a verifiable quote" : "date too far in the future");
}
