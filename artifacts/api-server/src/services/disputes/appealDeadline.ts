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

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

/**
 * Date spellings that unambiguously state `deadline`. Deliberately excludes
 * mm/dd ordering: an ambiguous numeric date that cannot be tied to the
 * extracted deadline must fall back to user confirmation, not verification.
 */
function statedDateVariants(deadline: Date): string[] {
  const y = deadline.getUTCFullYear();
  const m = deadline.getUTCMonth() + 1;
  const d = deadline.getUTCDate();
  const month = MONTHS[deadline.getUTCMonth()];
  const mon = month.slice(0, 3);
  const dd = String(d).padStart(2, "0");
  const mm = String(m).padStart(2, "0");
  return [
    `${y}-${mm}-${dd}`,
    `${dd}/${mm}/${y}`, `${d}/${m}/${y}`,
    `${dd}-${mm}-${y}`, `${d}-${m}-${y}`,
    `${dd}.${mm}.${y}`, `${d}.${m}.${y}`,
    `${d} ${month} ${y}`, `${d} ${mon} ${y}`,
    `${month} ${d}, ${y}`, `${month} ${d} ${y}`, `${mon} ${d}, ${y}`,
    `${y}/${mm}/${dd}`, `${y}.${mm}.${dd}`,
  ];
}

/**
 * The extracted date must actually be stated inside the supporting quote —
 * a real sentence from the document paired with an invented date is not
 * verification. Relative deadlines ("within 30 days") cannot be resolved
 * without a separately verified anchor date, so they never match here and
 * fall through to the suggestion/confirmation path.
 */
export function dateStatedInQuote(deadline: Date, quote: string): boolean {
  const q = normalize(quote);
  if (!q) return false;
  return statedDateVariants(deadline).some((v) => q.includes(normalize(v)));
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
  // Set when the quote IS found in the source but does not state the date —
  // reported distinctly so the reviewer knows the quote was real but the
  // date binding failed.
  let quoteFoundButDateMissing = false;

  // Page-level verification against the selected source document. The quote
  // must appear verbatim AND state the extracted date.
  if (pages) {
    const hit = quote ? findQuotePage(quote, pages) : null;
    if (hit && dateStatedInQuote(deadline, quote)) {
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
    if (hit) quoteFoundButDateMissing = true;
    // Pages were supplied but the quote is not verifiably tied to the date —
    // fall through to suggestion handling below.
  } else {
    // Legacy path: whole-text verification (used when page structure is absent).
    const sourceText = candidate.sourceText ?? "";
    const quoteInSource = quote.length > 0 && sourceText.length > 0 && quoteFoundInSource(quote, sourceText);
    if (quoteInSource && dateStatedInQuote(deadline, quote)) {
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
    if (quoteInSource) quoteFoundButDateMissing = true;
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
      reason: quoteFoundButDateMissing
        ? "quote found in source but does not state the extracted date"
        : quote ? "quote not found verbatim on the source document" : "no supporting quote extracted",
    };
  }
  return reject(delta < 0 ? "past deadline without a verifiable quote" : "date too far in the future");
}
