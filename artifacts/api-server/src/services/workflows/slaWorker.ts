import { prisma } from "@workspace/db-prisma";
import { logger } from "../../lib/logger";
import { recordClaimEvent } from "../events/claimEvents";
import { prepareEscalations } from "./escalationEngine";

/**
 * SLA monitoring worker. Every minute it finds running SLA clocks past their
 * due time, locks them transactionally (SKIP LOCKED), marks them breached,
 * writes the notification outbox row and records the claim event — all in ONE
 * transaction, so a crash can never leave a breached SLA without its
 * notification. Escalation preparation runs only after commit and produces
 * proposals, never automatic external calls.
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

export async function runSLATick(now = new Date()): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    const breached = await prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<BreachedClock[]>`
          SELECT
            s."id",
            s."claimId",
            s."label",
            s."dueAt",
            c."ownerId"
          FROM "SLAClock" s
          INNER JOIN "Claim" c
            ON c."id" = s."claimId"
          WHERE s."status" = 'running'
            AND s."dueAt" <= ${now}
          ORDER BY s."dueAt" ASC
          LIMIT ${BATCH}
          FOR UPDATE OF s SKIP LOCKED
        `;

        const newlyBreached: BreachedClock[] = [];

        for (const clock of rows) {
          const changed = await tx.sLAClock.updateMany({
            where: {
              id: clock.id,
              status: "running",
              dueAt: { lte: now },
            },
            data: {
              status: "breached",
              completedAt: now,
            },
          });

          if (changed.count !== 1) continue;

          const title = `SLA breached: ${clock.label ?? "workflow step"}`;

          // Notification + claim event commit atomically with the breach.
          // The unique dedupe key prevents duplicate notifications.
          await tx.notificationOutbox.upsert({
            where: { dedupeKey: `sla-breach:${clock.id}` },
            create: {
              ownerId: clock.ownerId,
              claimId: clock.claimId,
              dedupeKey: `sla-breach:${clock.id}`,
              kind: "sla_breach",
              payload: {
                title,
                body:
                  `A workflow deadline was missed. ` +
                  `Review the claim and choose a follow-up action.`,
                claimId: clock.claimId,
                url: `/claims/${clock.claimId}`,
                slaId: clock.id,
              } as object,
            },
            update: {},
          });

          // This must not silently fail — an error rolls back the whole
          // transaction so the next tick retries the SLA.
          await recordClaimEvent(
            {
              claimId: clock.claimId,
              type: "system",
              summary:
                `SLA breached: ${clock.label ?? "workflow step"} ` +
                `(due ${clock.dueAt.toISOString()})`,
              data: {
                source: "sla_worker",
                slaId: clock.id,
              },
            },
            tx,
          );

          newlyBreached.push(clock);
        }

        return newlyBreached;
      },
      {
        timeout: 30_000,
        maxWait: 10_000,
      },
    );

    // External preparation happens after the transaction commits.
    // These remain proposals, not automatic external calls.
    for (const clock of breached) {
      try {
        await prepareEscalations(clock.claimId, clock.ownerId);
      } catch (err) {
        logger.error(
          { err, claimId: clock.claimId, slaId: clock.id },
          "SLA escalation preparation failed",
        );
      }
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
