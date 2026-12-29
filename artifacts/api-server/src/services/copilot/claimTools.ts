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

const str = (v: unknown, max = 2000): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

const isoDate = (v: unknown): string | null => {
  const s = str(v, 40);
  if (!s) return null;
  return Number.isNaN(new Date(s).getTime()) ? "__invalid__" : s;
};

export interface NormalizedConsequentialArgs {
  ok: boolean;
  args?: Record<string, unknown>;
  error?: string;
}

/**
 * Tool-specific argument validation for consequential tools. Only the fields
 * each tool actually consumes are kept — model-supplied extras are dropped.
 */
export function validateConsequentialToolArgs(
  tool: ClaimToolName,
  raw: Record<string, unknown>,
): NormalizedConsequentialArgs {
  switch (tool) {
    case "initiate_claim_call": {
      const args: Record<string, unknown> = {};
      const partyId = str(raw.partyId, 100);
      if (partyId) args.partyId = partyId;
      const ivr = str(raw.ivr, 40);
      if (ivr) args.ivr = ivr;
      const language = str(raw.language, 20);
      if (language) args.language = language;
      return { ok: true, args };
    }
    case "send_document_request": {
      const title = str(raw.title, 300);
      if (!title) return { ok: false, error: "title is required" };
      const args: Record<string, unknown> = { title };
      const partyId = str(raw.partyId, 100);
      if (partyId) args.partyId = partyId;
      const description = str(raw.description, 5000);
      if (description) args.description = description;
      const documentType = str(raw.documentType, 100);
      if (documentType) args.documentType = documentType;
      const dueAt = isoDate(raw.dueAt);
      if (dueAt === "__invalid__") return { ok: false, error: "dueAt must be a valid date" };
      if (dueAt) args.dueAt = dueAt;
      return { ok: true, args };
    }
    case "schedule_claim_follow_up": {
      const args: Record<string, unknown> = {};
      const partyId = str(raw.partyId, 100);
      if (partyId) args.partyId = partyId;
      const title = str(raw.title, 300);
      if (title) args.title = title;
      const description = str(raw.description, 2000);
      if (description) args.description = description;
      const dueAt = isoDate(raw.dueAt);
      if (dueAt === "__invalid__") return { ok: false, error: "dueAt must be a valid date" };
      if (dueAt) args.dueAt = dueAt;
      return { ok: true, args };
    }
    case "coordinate_claim":
      return { ok: true, args: {} };
    default:
      return { ok: false, error: `Tool ${tool} is not a consequential tool` };
  }
}

/** Human-readable summary shown on the approval card before execution. */
export function describeConsequentialAction(
  tool: ClaimToolName,
  args: Record<string, unknown>,
  partyName?: string | null,
): { title: string; description: string } {
  const party = partyName ?? "the responsible party";
  switch (tool) {
    case "initiate_claim_call":
      return {
        title: `Call ${party} about this claim`,
        description:
          "Places ONE outbound phone call now through the consent-first Twilio flow. " +
          "The recipient must consent to transcription before the conversation is recorded. " +
          "Subject to party communication permission, the allowlisted number and daily/quiet-hour limits.",
      };
    case "send_document_request":
      return {
        title: `Request document from ${party}`,
        description:
          `Creates a document request for "${String(args.title ?? "")}" and generates a secure upload link. ` +
          "If the party has email or SMS permission, the link may also be delivered to them — " +
          "the link grants upload access to this request only and expires automatically.",
      };
    case "schedule_claim_follow_up":
      return {
        title: `Schedule automatic follow-up call with ${party}`,
        description:
          "Creates a follow-up action. At the next reminder the system may place ONE automatic call " +
          "to the responsible party — not a call right now — within call budgets, quiet hours and consent limits.",
      };
    case "coordinate_claim":
      return {
        title: "Run the claim coordination plan",
        description:
          "Executes the coordination plan within configured limits: creates secure upload links for pending " +
          "document requests and schedules follow-up actions for overdue parties. Bounded per claim per day.",
      };
    default:
      return { title: tool, description: "Execute this action." };
  }
}
