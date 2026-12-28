import { prisma } from "@workspace/db-prisma";
import { buildActionDedupeKey } from "./actionDeduplication";
import { computeFirstReminderAt } from "./actionScheduler";
import type { ActionCategory } from "./actionExtractor";

export interface ProposeActionInput {
  claimId: string;
  title: string;
  description?: string | null;
  category: ActionCategory | string;
  responsiblePartyId?: string | null;
  responsiblePartyRole?: string | null;
  dueAt?: Date | string | null;
  requiresApproval?: boolean;
  sourceType?: "document" | "call" | "user" | "system";
  sourceId?: string | null;
  sourceEventId?: string | null;
  sourceCallId?: string | null;
  sourceFileId?: string | null;
  dedupeKey?: string | null;
  actorId?: string | null;
}

async function addEvent(claimId: string, type: string, summary: string, data?: object) {
  await prisma.claimEvent.create({ data: { claimId, type, summary, data: (data ?? {}) as object } });
}

/** AI proposals stay "proposed"; manual/system actions can be created active. */
export async function proposeClaimAction(input: ProposeActionInput) {
  const requiresApproval = input.requiresApproval ?? input.sourceType !== "user";
  const dueAt =
    input.dueAt == null ? null
    : input.dueAt instanceof Date ? input.dueAt
    : !Number.isNaN(new Date(input.dueAt).getTime()) ? new Date(input.dueAt)
    : null;
  const dedupeKey =
    input.dedupeKey ??
    buildActionDedupeKey({
      claimId: input.claimId,
      category: input.category,
      title: input.title,
      sourceType: input.sourceType,
      sourceId: input.sourceId ?? undefined,
    });

  const existing = await prisma.claimAction.findFirst({
    where: { claimId: input.claimId, dedupeKey },
  });
  if (existing) return { action: existing, created: false };

  // Resolve a responsible party by role when an explicit party id is not given.
  let responsiblePartyId = input.responsiblePartyId ?? null;
  if (!responsiblePartyId && input.responsiblePartyRole) {
    const party = await prisma.claimParty.findFirst({
      where: { claimId: input.claimId, role: input.responsiblePartyRole },
      select: { id: true },
    });
    responsiblePartyId = party?.id ?? null;
  }

  const action = await prisma.claimAction.create({
    data: {
      claimId: input.claimId,
      category: input.category,
      title: input.title.slice(0, 500),
      description: input.description?.slice(0, 5000) ?? null,
      status: requiresApproval ? "proposed" : "active",
      responsiblePartyId,
      dueAt,
      nextReminderAt: requiresApproval ? null : computeFirstReminderAt(dueAt),
      requiresApproval,
      approvedAt: requiresApproval ? null : new Date(),
      approvedBy: requiresApproval ? null : (input.actorId ?? "user"),
      sourceEventId: input.sourceEventId ?? null,
      sourceCallId: input.sourceCallId ?? null,
      sourceFileId: input.sourceFileId ?? null,
      dedupeKey,
    },
  });

  await addEvent(
    input.claimId,
    "action_proposed",
    requiresApproval ? `Action proposed: ${action.title}` : `Action added: ${action.title}`,
    { actionId: action.id, category: action.category, source: input.sourceType ?? "system" },
  );
  return { action, created: true };
}

export async function approveClaimAction(actionId: string, claimId: string, userId: string) {
  const action = await prisma.claimAction.findFirst({ where: { id: actionId, claimId } });
  if (!action) return null;
  if (action.status !== "proposed") return { action, changed: false };
  const updated = await prisma.claimAction.update({
    where: { id: action.id },
    data: {
      status: "active",
      approvedAt: new Date(),
      approvedBy: userId,
      nextReminderAt: action.reminderEnabled ? computeFirstReminderAt(action.dueAt) : null,
    },
  });
  await addEvent(claimId, "action_approved", `Action approved: ${updated.title}`, { actionId: updated.id });
  return { action: updated, changed: true };
}

export async function completeClaimAction(actionId: string, claimId: string, userId?: string) {
  const action = await prisma.claimAction.findFirst({ where: { id: actionId, claimId } });
  if (!action) return null;
  if (action.status === "completed" || action.status === "cancelled") return { action, changed: false };
  const updated = await prisma.claimAction.update({
    where: { id: action.id },
    data: { status: "completed", completedAt: new Date(), nextReminderAt: null },
  });
  await addEvent(claimId, "action_completed", `Action completed: ${updated.title}`, { actionId: updated.id, by: userId ?? null });
  return { action: updated, changed: true };
}

export async function cancelClaimAction(actionId: string, claimId: string, userId?: string) {
  const action = await prisma.claimAction.findFirst({ where: { id: actionId, claimId } });
  if (!action) return null;
  if (action.status === "completed" || action.status === "cancelled") return { action, changed: false };
  const updated = await prisma.claimAction.update({
    where: { id: action.id },
    data: { status: "cancelled", nextReminderAt: null },
  });
  await addEvent(claimId, "action_cancelled", `Action cancelled: ${updated.title}`, { actionId: updated.id, by: userId ?? null });
  return { action: updated, changed: true };
}

export async function listClaimActions(claimId: string) {
  return prisma.claimAction.findMany({
    where: { claimId },
    orderBy: [{ status: "asc" }, { dueAt: "asc" }, { createdAt: "desc" }],
    include: {
      responsibleParty: { select: { id: true, role: true, name: true, organization: true } },
    },
  });
}

export async function getOverdueClaimActions(now = new Date()) {
  return prisma.claimAction.findMany({
    where: {
      status: "active",
      dueAt: { lt: now },
      reminderEnabled: true,
    },
    include: { claim: { select: { id: true, ownerId: true } } },
  });
}
