import { prisma } from "@workspace/db-prisma";
import { logger } from "../../lib/logger";
import { MAX_REMINDERS, computeNextReminderAt } from "./actionScheduler";
import { isQuietHours, quietHoursDeferral } from "../quietHours";
import { placeFollowUpCall } from "./autoCallService";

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
  // Follow-up calls are placed AFTER the reminder transaction commits so a
  // slow Twilio request never holds row locks. Each action's schedule already
  // advanced inside the transaction, so a reminder (and its call attempt)
  // fires at most once per interval across all worker instances.
  const callCandidates: DueReminderAction[] = [];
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

          if (action.category === "insurer_follow_up") callCandidates.push(action);

          count++;
        }

        return count;
      },
      {
        timeout: 30_000,
        maxWait: 10_000,
      }
    );

    for (const action of callCandidates) {
      try {
        const result = await placeFollowUpCall({
          claimId: action.claimId,
          ownerId: action.ownerId,
          actionId: action.id,
          partyId: action.responsiblePartyId,
          source: "auto_reminder",
          now,
        });
        if (!result.ok) {
          logger.info({ actionId: action.id, claimId: action.claimId, reason: result.reason }, "auto follow-up call skipped");
        }
      } catch (err) {
        logger.error({ err, actionId: action.id }, "auto follow-up call failed");
      }
    }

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
  }, POLL_MS);
  timer.unref();
  logger.info({ pollMs: POLL_MS }, "claim reminder worker started");
}

export function stopClaimReminderWorker(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
