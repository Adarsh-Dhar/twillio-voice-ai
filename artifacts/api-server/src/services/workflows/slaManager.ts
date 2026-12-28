import { prisma, Prisma } from "@workspace/db-prisma";

/**
 * SLA clocks. Configurable per workflow step; the engine starts a clock when
 * a step activates and completes it when the step completes. Breaches and
 * upcoming deadlines feed the escalation engine.
 *
 * All functions accept an optional transaction client so callers can keep
 * SLA mutations atomic with the workflow changes that caused them.
 */

type DbClient = Prisma.TransactionClient | typeof prisma;

export async function startSLA(
  client: DbClient,
  opts: {
    claimId: string;
    workflowStepId?: string | null;
    workflowInstanceStepId?: string | null;
    label?: string | null;
    slaHours: number;
  },
) {
  const db = client as typeof prisma;
  const startAt = new Date();
  const dueAt = new Date(startAt.getTime() + opts.slaHours * 3600_000);
  return db.sLAClock.create({
    data: {
      claimId: opts.claimId,
      workflowStepId: opts.workflowStepId ?? null,
      workflowInstanceStepId: opts.workflowInstanceStepId ?? null,
      label: opts.label ?? null,
      startAt,
      dueAt,
      status: "running",
    },
  });
}

/** Pause an SLA — scoped to the claim so one claim cannot pause another's clock. */
export async function pauseSLA(claimId: string, slaId: string, client?: DbClient) {
  const db = (client ?? prisma) as typeof prisma;
  return db.sLAClock.updateMany({
    where: { id: slaId, claimId, status: "running" },
    data: { status: "paused", pausedAt: new Date() },
  });
}

/** Resume an SLA — scoped to the claim. */
export async function resumeSLA(claimId: string, slaId: string, client?: DbClient) {
  const db = (client ?? prisma) as typeof prisma;
  const clock = await db.sLAClock.findFirst({ where: { id: slaId, claimId } });
  if (!clock || clock.status !== "paused" || !clock.pausedAt) return null;
  const pausedMs = Date.now() - clock.pausedAt.getTime();
  return db.sLAClock.update({
    where: { id: slaId },
    data: {
      status: "running",
      pausedAt: null,
      dueAt: new Date(clock.dueAt.getTime() + pausedMs),
    },
  });
}

export async function completeSLA(slaId: string, met: boolean, client?: DbClient) {
  const db = (client ?? prisma) as typeof prisma;
  return db.sLAClock.updateMany({
    where: { id: slaId, status: { in: ["running", "paused"] } },
    data: { status: met ? "met" : "breached", completedAt: new Date() },
  });
}

export async function completeSLAsForStep(workflowInstanceStepId: string, client?: DbClient) {
  const db = (client ?? prisma) as typeof prisma;
  const clocks = await db.sLAClock.findMany({
    where: { workflowInstanceStepId, status: { in: ["running", "paused"] } },
  });
  const now = new Date();
  for (const c of clocks) {
    const breached = c.dueAt < now;
    await db.sLAClock.update({
      where: { id: c.id },
      data: { status: breached ? "breached" : "met", completedAt: now },
    });
  }
  return clocks.length;
}

/** Clocks needing attention: breached or due within `withinHours`. */
export async function getActiveClocks(claimId: string, withinHours = 24) {
  const horizon = new Date(Date.now() + withinHours * 3600_000);
  return prisma.sLAClock.findMany({
    where: {
      claimId,
      status: { in: ["running", "paused"] },
      dueAt: { lte: horizon },
    },
    orderBy: { dueAt: "asc" },
  });
}
