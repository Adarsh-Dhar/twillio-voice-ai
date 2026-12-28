/**
 * Claim status state machine. Deterministic — the AI never sets statuses.
 * Each transition lists allowed sources; consequential transitions require
 * verified insurer evidence or an explicit user action.
 */

export const CLAIM_STATUSES = [
  "draft", "readiness", "review", "awaiting_documents", "ready_for_submission",
  "submitted", "under_review", "additional_info_requested",
  "approved", "partially_approved", "rejected",
  "dispute", "appeal_prepared", "appeal_submitted",
  "resolved", "paid", "closed",
] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export interface Transition {
  from: ClaimStatus[];
  to: ClaimStatus;
  /** Sources allowed to trigger this transition. */
  sources: ("user" | "verified" | "system" | "integration")[];
  description: string;
}

const ALL = [...CLAIM_STATUSES];

export const TRANSITIONS: Transition[] = [
  { from: ["draft"], to: "readiness", sources: ["system", "user"], description: "Claim entered readiness assessment" },
  { from: ["readiness"], to: "review", sources: ["system", "user"], description: "Readiness assessed" },
  { from: ["review"], to: "awaiting_documents", sources: ["system"], description: "Blocking evidence requirements found" },
  { from: ["review", "awaiting_documents"], to: "ready_for_submission", sources: ["system", "user"], description: "No blockers remain" },
  { from: ["ready_for_submission", "awaiting_documents"], to: "submitted", sources: ["user", "verified", "integration"], description: "Claim submitted to insurer" },
  { from: ["submitted"], to: "under_review", sources: ["verified", "integration", "system", "user"], description: "Insurer acknowledged / under review" },
  { from: ["under_review"], to: "additional_info_requested", sources: ["verified", "integration"], description: "Insurer requested more information" },
  { from: ["additional_info_requested", "under_review"], to: "under_review", sources: ["system"], description: "Additional information provided" },
  { from: ["under_review", "submitted"], to: "approved", sources: ["verified", "user", "integration"], description: "Insurer approved (requires verified evidence or user confirmation)" },
  { from: ["under_review", "submitted"], to: "partially_approved", sources: ["verified", "user", "integration"], description: "Insurer partially approved" },
  { from: ["under_review", "submitted"], to: "rejected", sources: ["verified", "user", "integration"], description: "Insurer rejected" },
  // Actual payment is distinct from a settlement offer — only a confirmed
  // payment (verified integration or explicit policyholder confirmation)
  // may move the claim to paid.
  { from: ["approved", "partially_approved", "resolved"], to: "paid", sources: ["verified", "user", "integration"], description: "Payment confirmed received" },
  { from: ["approved", "partially_approved", "rejected"], to: "dispute", sources: ["user", "system"], description: "Dispute opened" },
  { from: ["dispute"], to: "appeal_prepared", sources: ["user", "system"], description: "Appeal draft prepared" },
  { from: ["appeal_prepared"], to: "appeal_submitted", sources: ["user", "verified"], description: "Appeal submitted" },
  { from: ["appeal_submitted", "dispute"], to: "resolved", sources: ["verified", "user"], description: "Dispute resolved" },
  { from: ["resolved", "approved", "paid", "rejected"], to: "closed", sources: ["user"], description: "Claim closed by policyholder" },
];

export interface TransitionResult {
  allowed: boolean;
  to?: ClaimStatus;
  reason?: string;
}

/** Can `from` transition to `to` by `source`? */
export function canTransition(from: string, to: string, source: string): TransitionResult {
  const t = TRANSITIONS.find((tr) => tr.to === to);
  if (!t) return { allowed: false, reason: `unknown target status: ${to}` };
  if (!t.from.includes(from as ClaimStatus)) {
    return { allowed: false, reason: `cannot transition from ${from} to ${to}` };
  }
  if (!t.sources.includes(source as never)) {
    return { allowed: false, reason: `transition to ${to} requires source in [${t.sources.join(", ")}] — got ${source}` };
  }
  return { allowed: true, to: to as ClaimStatus };
}

/** All statuses reachable from `from` by `source`. */
export function reachableStatuses(from: string, source: string): ClaimStatus[] {
  return TRANSITIONS
    .filter((t) => t.from.includes(from as ClaimStatus) && t.sources.includes(source as never))
    .map((t) => t.to);
}
