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
  "get_workflow_status",
  "get_escalation_recommendations",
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
  "get_workflow_status",
  "get_escalation_recommendations",
]);

export const PROPOSED_ACTION_TOOLS: ReadonlySet<ClaimToolName> = new Set([
  "propose_claim_action",
  "draft_claim_appeal",
]);

/**
 * Consequential tools would perform external side effects (calls, submissions,
 * document sharing). None exist yet — this set exists so the permission model
 * is explicit and any future addition is gated behind approval.
 */
export const CONSEQUENTIAL_TOOLS: ReadonlySet<ClaimToolName> = new Set([]);

export function isClaimTool(name: string): name is ClaimToolName {
  return (CLAIM_TOOLS as readonly string[]).includes(name);
}
