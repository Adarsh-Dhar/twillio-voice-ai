import { prisma } from "@workspace/db-prisma";
import { logger } from "../../lib/logger";
import { recordClaimEvent } from "../events/claimEvents";
import { prepareEscalations } from "./escalationEngine";

/**
 * SLA monitoring worker. Every minute it finds running SLA clocks past their
 * due time, locks them transactionally (SKIP LOCKED), marks them breached,
 * notifies the policyholder through the notification outbox, records a claim
 * event and logs escalation recommendations.
 */

const POLL_MS = Number(process.env.SLA_WORKER_POLL_MS ?? 60_000);
const BATCH = 50;

let timer: NodeJS.Timeout | null = null;
let running = false;

interface BreachedClock {
  id: string;
  claimId: string;
  label: string | null;
  dueAt: Date;
  ownerId: string;
}

async function notifyBreach(clock: BreachedClock) {
  const title = `SLA breached: ${clock.label ?? "workflow step"}`;
  await prisma.notificationOutbox.upsert({
    where: { dedupeKey: `sla-breach:${clock.id}` },
    create: {
      ownerId: clock.ownerId,
      claimId: clock.claimId,
      dedupeKey: `sla-breach:${clock.id}`,
      kind: "sla_breach",
      payload: {
        title,
        body: `A workflow deadline was missed${clock.label ? `: ${clock.label}` : ""}. You can escalate or follow up with the insurer.`,
        claimId: clock.claimId,
        url: `/claims/${clock.claimId}`,
      } as object,
    },
    update: {},
  });
}

export async function runSLATick(now = new Date()): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    const breached = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<BreachedClock[]>`
        SELECT s."id", s."claimId", s."label", s."dueAt", c."ownerId"
        FROM "SLAClock" s
        INNER JOIN "Claim" c ON c."id" = s."claimId"
        WHERE s."status" = 'running'
          AND s."dueAt" < ${now}
        ORDER BY s."dueAt" ASC
        LIMIT ${BATCH}
        FOR UPDATE OF s SKIP LOCKED
      `;
      for (const clock of rows) {
        await tx.sLAClock.update({
          where: { id: clock.id },
          data: { status: "breached", completedAt: now },
        });
        await recordClaimEvent({
          claimId: clock.claimId,
          type: "system",
          summary: `SLA breached: ${clock.label ?? "workflow step"} (due ${clock.dueAt.toISOString()})`,
          data: { source: "sla_worker", slaId: clock.id },
        }, tx).catch(() => {});
      }
      return rows;
    });

    for (const clock of breached) {
      await notifyBreach(clock).catch((err) =>
        logger.warn({ err, slaId: clock.id }, "SLA breach notification failed"),
      );
      // Escalation recommendations are proposals only — they never contact
      // external parties without explicit policyholder approval. Runs once
      // per clock because the SLA is already marked breached.
      await prepareEscalations(clock.claimId, clock.ownerId).catch((err) =>
        logger.warn({ err, claimId: clock.claimId }, "escalation preparation failed"),
      );
    }
    return breached.length;
  } finally {
    running = false;
  }
}

export function startSLAWorker(): void {
  if (timer) return;
  timer = setInterval(() => {
    runSLATick().catch((err) => logger.error({ err }, "SLA worker tick failed"));
  }, POLL_MS);
  timer.unref();
  logger.info({ pollMs: POLL_MS }, "SLA worker started");
}

export function stopSLAWorker(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
