import { prisma } from "@workspace/db-prisma";
import { logger } from "../../lib/logger";
import { MAX_REMINDERS, computeNextReminderAt } from "./actionScheduler";
import { isQuietHours, quietHoursDeferral } from "../quietHours";
import { autoCallsEnabled, enqueueAutoCallAttempt, runAutoCallTick } from "./autoCallService";

const POLL_MS = Number(process.env.CLAIM_REMINDER_POLL_MS ?? 60_000);
const BATCH = 50;

let timer: NodeJS.Timeout | null = null;

interface DueReminderAction {
  id: string;
  claimId: string;
  ownerId: string;
  title: string;
  category: string;
  dueAt: Date | null;
  nextReminderAt: Date;
  reminderCount: number;
  responsiblePartyId: string | null;
}

/**
 * Atomically:
 * 1. Locks due actions.
 * 2. Creates idempotent notification records.
 * 3. Advances their reminder schedule.
 *
 * Multiple server instances can execute this safely.
 */
export async function runReminderTick(now = new Date()): Promise<number> {
  // Call requests are enqueued as durable ClaimAutoCallAttempt rows INSIDE the
  // same transaction that advances each reminder — a crash after commit can
  // never lose a scheduled call. runAutoCallTick (below) processes them.
  try {
    const enqueued = await prisma.$transaction(
      async (tx) => {
        const dueActions = await tx.$queryRaw<DueReminderAction[]>`
          SELECT
            ca."id",
            ca."claimId",
            c."ownerId",
            ca."title",
            ca."category",
            ca."dueAt",
            ca."nextReminderAt",
            ca."reminderCount",
            ca."responsiblePartyId"

          FROM "ClaimAction" AS ca

          INNER JOIN "Claim" AS c
            ON c."id" = ca."claimId"

          WHERE
            ca."status" = 'active'
            AND ca."reminderEnabled" = TRUE
            AND ca."nextReminderAt" IS NOT NULL
            AND ca."nextReminderAt" <= ${now}
            AND ca."reminderCount" < ${MAX_REMINDERS}

          ORDER BY ca."nextReminderAt" ASC

          LIMIT ${BATCH}

          FOR UPDATE OF ca SKIP LOCKED
        `;

        let count = 0;

        for (const action of dueActions) {
          const owner = await tx.account.findUnique({
            where: { id: action.ownerId },
            select: {
              timezone: true,
              quietHoursStart: true,
              quietHoursEnd: true,
            },
          });

          const availableAt =
            owner && isQuietHours(owner, now)
              ? quietHoursDeferral(owner, now)
              : now;

          // This key identifies this exact reminder occurrence.
          const dedupeKey =
            `action-reminder:${action.id}:` +
            action.nextReminderAt.toISOString();

          await tx.notificationOutbox.upsert({
            where: { dedupeKey },

            create: {
              ownerId: action.ownerId,
              claimId: action.claimId,
              actionId: action.id,

              dedupeKey,
              kind: "claim_action_reminder",

              payload: {
                title: action.title,
                body: `A claim action needs your attention: ${action.title}`,
                actionId: action.id,
                claimId: action.claimId,
                category: action.category,
                dueAt: action.dueAt?.toISOString() ?? null,
                url: `/claims/${action.claimId}`,
              } as object,

              availableAt,
            },

            update: {},
          });

          const nextCount = action.reminderCount + 1;
          const exhausted = nextCount >= MAX_REMINDERS;

          await tx.claimAction.update({
            where: { id: action.id },

            data: {
              reminderCount: nextCount,
              nextReminderAt: exhausted
                ? null
                : computeNextReminderAt(now),
            },
          });

          // Durable call request for this exact reminder occurrence. The
          // idempotency key binds it to the action and the precise
          // nextReminderAt that fired, so replays cannot double-dial.
          if (action.category === "insurer_follow_up" && autoCallsEnabled()) {
            await enqueueAutoCallAttempt(tx, {
              claimId: action.claimId,
              ownerId: action.ownerId,
              actionId: action.id,
              partyId: action.responsiblePartyId,
              source: "auto_reminder",
              idempotencyKey: `auto-reminder:${action.id}:${action.nextReminderAt.toISOString()}`,
              now,
            });
          }

          count++;
        }

        return count;
      },
      {
        timeout: 30_000,
        maxWait: 10_000,
      }
    );

    // Process queued call attempts after the reminder transaction commits.
    await runAutoCallTick(now).catch((err) =>
      logger.error({ err }, "auto call tick failed"),
    );

    return enqueued;
  } catch (err) {
    logger.error(
      { err },
      "claim reminder transaction failed"
    );

    throw err;
  }
}

export function startClaimReminderWorker(): void {
  if (timer) return;
  timer = setInterval(() => {
    runReminderTick().catch((err) => logger.error({ err }, "claim reminder tick failed"));
    runAutoCallTick().catch((err) => logger.error({ err }, "auto call tick failed"));
  }, POLL_MS);
  timer.unref();
  logger.info({ pollMs: POLL_MS }, "claim reminder worker started");
}

export function stopClaimReminderWorker(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
