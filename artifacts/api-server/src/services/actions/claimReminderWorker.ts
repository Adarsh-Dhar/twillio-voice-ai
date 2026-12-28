import { prisma } from "@workspace/db-prisma";
import { logger } from "../../lib/logger";
import { MAX_REMINDERS, computeNextReminderAt } from "./actionScheduler";

const POLL_MS = Number(process.env.CLAIM_REMINDER_POLL_MS ?? 60_000);
const BATCH = 50;

function isQuietHours(account: { timezone: string | null; quietHoursStart: number | null; quietHoursEnd: number | null }, at: Date): boolean {
  const start = account.quietHoursStart;
  const end = account.quietHoursEnd;
  if (start == null || end == null || start === end) return false;
  const hour = Number(
    new Intl.DateTimeFormat("en-US", { hour: "numeric", hour12: false, timeZone: account.timezone ?? undefined }).format(at),
  );
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

interface TzParts { year: number; month: number; day: number; hour: number; minute: number; second: number }

function tzParts(date: Date, timeZone: string): TzParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour") % 24, minute: get("minute"), second: get("second") };
}

/** Offset (local - UTC) in ms for `timeZone` at instant `date`. */
function tzOffsetMs(timeZone: string, date: Date): number {
  const p = tzParts(date, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - date.getTime();
}

/** Converts a wall-clock time in `timeZone` to the corresponding UTC instant (DST-safe). */
function zonedTimeToUtc(timeZone: string, p: TzParts, hour: number): Date {
  const guess = Date.UTC(p.year, p.month - 1, p.day, hour, 0, 0);
  let utc = guess - tzOffsetMs(timeZone, new Date(guess));
  // Recompute once: the offset at the guessed instant may differ across a DST edge.
  utc = guess - tzOffsetMs(timeZone, new Date(utc));
  return new Date(utc);
}

/** Defer delivery to the next `quietHoursEnd` o'clock in the account's own timezone. */
function quietHoursDeferral(account: { timezone: string | null; quietHoursStart: number | null; quietHoursEnd: number | null }, at: Date): Date {
  const end = account.quietHoursEnd ?? 8;
  const tz = account.timezone ?? "UTC";
  const local = tzParts(at, tz);
  let d = zonedTimeToUtc(tz, local, end);
  if (d.getTime() <= at.getTime()) {
    const next = new Date(Date.UTC(local.year, local.month - 1, local.day + 1));
    d = zonedTimeToUtc(tz, { ...local, year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() }, end);
  }
  return d;
}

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
            ca."reminderCount"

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

          count++;
        }

        return count;
      },
      {
        timeout: 30_000,
        maxWait: 10_000,
      }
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
  }, POLL_MS);
  timer.unref();
  logger.info({ pollMs: POLL_MS }, "claim reminder worker started");
}

export function stopClaimReminderWorker(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
