/**
 * Validates an AI-extracted appeal deadline before it is stored on a dispute.
 * A candidate is only trusted when it is a sane date AND either its verbatim
 * quote is found in the source text or it sits inside a plausible appeal
 * window. Everything else is recorded as unverified but never written to
 * `deadlineAt`.
 */

export interface AppealDeadlineCandidate {
  /** ISO-8601 date string extracted by the model. */
  raw: string | null | undefined;
  /** Verbatim quote from the source documents stating the deadline. */
  quote?: string | null;
  /** The document text the quote must appear in. */
  sourceText?: string | null;
  now?: Date;
}

export interface AppealDeadlineVerdict {
  deadlineAt: Date | null;
  /** True when the date may be stored as the dispute deadline. */
  accepted: boolean;
  /** True when the supporting quote was found verbatim in the source text. */
  verified: boolean;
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

export function validateAppealDeadline(candidate: AppealDeadlineCandidate): AppealDeadlineVerdict {
  const now = candidate.now ?? new Date();
  const raw = candidate.raw?.trim();
  if (!raw) return { deadlineAt: null, accepted: false, verified: false, reason: "no deadline extracted" };

  const deadline = new Date(raw);
  if (Number.isNaN(deadline.getTime())) {
    return { deadlineAt: null, accepted: false, verified: false, reason: "unparseable date" };
  }
  const delta = deadline.getTime() - now.getTime();
  if (delta > MAX_FUTURE_MS || delta < -MAX_PAST_MS) {
    return { deadlineAt: null, accepted: false, verified: false, reason: "date outside plausible appeal window" };
  }

  const quote = candidate.quote?.trim() ?? "";
  const sourceText = candidate.sourceText ?? "";
  const verified = quote.length > 0 && sourceText.length > 0 && quoteFoundInSource(quote, sourceText);

  if (verified) {
    return { deadlineAt: deadline, accepted: true, verified: true };
  }
  // Without a verifiable quote, only accept future dates inside a normal
  // appeal window — a hallucinated or stale past date must not be stored.
  if (delta >= 0 && delta <= MAX_UNVERIFIED_FUTURE_MS) {
    return {
      deadlineAt: deadline,
      accepted: true,
      verified: false,
      reason: quote ? "quote not found verbatim in source text" : "no supporting quote extracted",
    };
  }
  return {
    deadlineAt: null,
    accepted: false,
    verified: false,
    reason: delta < 0 ? "past deadline without a verifiable quote" : "date too far in the future",
  };
}
