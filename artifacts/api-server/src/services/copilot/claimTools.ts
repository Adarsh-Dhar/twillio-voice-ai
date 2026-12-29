export const CLAIM_TOOLS = [
  "get_claim_overview",
  "get_policy_coverage",
  "search_claim_documents",
  "get_missing_evidence",
  "list_claim_actions",
  "get_party_information",
  "compare_settlement",
  "prepare_insurer_call",
  "propose_claim_action",
  "draft_claim_appeal",
  "evaluate_policy_coverage",
  "assess_claim_readiness",
  "compare_policy_versions",
  "get_insurer_capabilities",
  "get_external_claim_status",
  "get_workflow_status",
  "get_workflow_history",
  "get_sla_deadlines",
  "get_escalation_recommendations",
  "recommend_next_action",
  "get_valuation_benchmarks",
  "get_party_responsibilities",
  "list_document_requests",
  "get_document_requests",
  "get_coordination_status",
  "prepare_escalation",
  "prepare_document_request",
  "initiate_claim_call",
  "send_document_request",
  "schedule_claim_follow_up",
  "coordinate_claim",
] as const;

export type ClaimToolName = (typeof CLAIM_TOOLS)[number];

/** Tools that only read data. Everything else creates drafts/proposals, never side effects. */
export const READ_ONLY_TOOLS: ReadonlySet<ClaimToolName> = new Set([
  "get_claim_overview",
  "get_policy_coverage",
  "search_claim_documents",
  "get_missing_evidence",
  "list_claim_actions",
  "get_party_information",
  "compare_settlement",
  "prepare_insurer_call",
  "evaluate_policy_coverage",
  "assess_claim_readiness",
  "compare_policy_versions",
  "get_insurer_capabilities",
  "get_external_claim_status",
  "get_workflow_status",
  "get_workflow_history",
  "get_sla_deadlines",
  "get_escalation_recommendations",
  "recommend_next_action",
  "get_valuation_benchmarks",
  "get_party_responsibilities",
  "list_document_requests",
  "get_document_requests",
  "get_coordination_status",
]);

/** Tools that create proposals/drafts requiring explicit user approval. */
export const PROPOSED_ACTION_TOOLS: ReadonlySet<ClaimToolName> = new Set([
  "propose_claim_action",
  "draft_claim_appeal",
  "prepare_escalation",
  "prepare_document_request",
]);

/**
 * Consequential tools perform real external side effects (phone calls, secure
 * share links, scheduled auto-dial follow-ups). They execute immediately but
 * only within configured limits: party communication consent, the Twilio
 * allowlist, per-action/per-claim daily call budgets and owner quiet hours.
 * CLAIM_AUTO_CALLS_ENABLED=false disables automatic dialing entirely.
 */
export const CONSEQUENTIAL_TOOLS: ReadonlySet<ClaimToolName> = new Set([
  "initiate_claim_call",
  "send_document_request",
  "schedule_claim_follow_up",
  "coordinate_claim",
]);

export function isClaimTool(name: string): name is ClaimToolName {
  return (CLAIM_TOOLS as readonly string[]).includes(name);
}
