/**
 * Trusted workflow event types. These may ONLY be produced inside the
 * backend — never accepted from public/API request bodies. The source is
 * derived by the producing service, not supplied by the caller.
 */
export const WORKFLOW_EVENTS = [
  "claim.created",
  "readiness.completed",
  "evidence.all_verified",
  "claim.submitted",
  "insurer.acknowledged",
  "insurer.decision",
  "settlement.received",
  "claim.closed",
  "claim.dispute_opened",
  "claim.dispute_resolved",
  // Cashless lifecycle events — also backend-derived only.
  "preauth.received",
  "treatment.completed",
] as const;

export type WorkflowEventType = (typeof WORKFLOW_EVENTS)[number];

export function isWorkflowEventType(value: string): value is WorkflowEventType {
  return (WORKFLOW_EVENTS as readonly string[]).includes(value);
}

/** Sources the workflow engine accepts for status transitions. */
export const WORKFLOW_EVENT_SOURCES = ["system", "integration", "verified", "user"] as const;
export type WorkflowEventSource = (typeof WORKFLOW_EVENT_SOURCES)[number];

export function isWorkflowEventSource(value: string): value is WorkflowEventSource {
  return (WORKFLOW_EVENT_SOURCES as readonly string[]).includes(value);
}
