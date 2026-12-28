import { prisma } from "@workspace/db-prisma";
import { proposeClaimAction } from "../actions/actionService";
import { recordClaimEvent } from "../events/claimEvents";
import { getActiveClocks } from "./slaManager";

/**
 * Escalation engine: turns SLA breaches, overdue actions and blocked steps
 * into recommended escalations. It PROPOSES actions — external
 * communications still require explicit user authorization.
 */

export interface EscalationCandidate {
  kind: "sla_breach" | "sla_due_soon" | "overdue_action" | "blocked_step";
  severity: "high" | "medium" | "low";
  title: string;
  description: string;
  dueAt: Date | null;
}

export async function findEscalations(claimId: string): Promise<EscalationCandidate[]> {
  const out: EscalationCandidate[] = [];
  const now = new Date();

  const clocks = await getActiveClocks(claimId, 72);
  for (const c of clocks) {
    const breached = c.dueAt < now;
    out.push({
      kind: breached ? "sla_breach" : "sla_due_soon",
      severity: breached ? "high" : "medium",
      title: breached ? `SLA breached: ${c.label ?? "workflow step"}` : `SLA due soon: ${c.label ?? "workflow step"}`,
      description: `Due ${c.dueAt.toISOString()}`,
      dueAt: c.dueAt,
    });
  }

  const overdueActions = await prisma.claimAction.findMany({
    where: { claimId, status: { in: ["proposed", "active", "blocked"] }, dueAt: { lt: now } },
    take: 20,
  });
  for (const a of overdueActions) {
    out.push({
      kind: "overdue_action",
      severity: "medium",
      title: `Overdue action: ${a.title}`,
      description: a.description ?? "Action past its due date",
      dueAt: a.dueAt,
    });
  }

  const blockedSteps = await prisma.workflowInstanceStep.findMany({
    where: { instance: { claimId }, status: "blocked" },
    take: 10,
  });
  for (const s of blockedSteps) {
    out.push({
      kind: "blocked_step",
      severity: "high",
      title: `Blocked workflow step: ${s.stepCode}`,
      description: s.blockingReason ?? "Step is blocked",
      dueAt: null,
    });
  }

  return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "high" ? -1 : 1));
}

/** Propose escalation actions for approval — never executes external comms. */
export async function prepareEscalations(claimId: string, actorId: string) {
  const candidates = await findEscalations(claimId);
  const created = [];
  for (const c of candidates.slice(0, 5)) {
    const { action } = await proposeClaimAction({
      claimId,
      title: c.title.slice(0, 300),
      description: c.description,
      category: "deadline",
      dueAt: c.dueAt?.toISOString() ?? null,
      requiresApproval: true,
      sourceType: "system",
      actorId,
    });
    created.push(action.id);
  }
  if (created.length > 0) {
    await recordClaimEvent({
      claimId,
      type: "system",
      summary: `${created.length} escalation action(s) proposed`,
      data: { source: "escalation_engine", actionIds: created },
    }).catch(() => {});
  }
  return { proposed: created.length, candidates };
}
