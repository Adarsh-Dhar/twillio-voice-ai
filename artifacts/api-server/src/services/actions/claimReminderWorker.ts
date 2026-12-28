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
let running = false;

/** Finds due ClaimActions and enqueues idempotent NotificationOutbox rows. */
export async function runReminderTick(now = new Date()): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    const due = await prisma.claimAction.findMany({
      where: {
        status: "active",
        reminderEnabled: true,
        nextReminderAt: { lte: now },
        reminderCount: { lt: MAX_REMINDERS },
      },
      take: BATCH,
      orderBy: { nextReminderAt: "asc" },
      include: {
        claim: { select: { id: true, ownerId: true, claimNumber: true } },
      },
    });

    let enqueued = 0;
    for (const action of due) {
      try {
        const owner = await prisma.account.findUnique({
          where: { id: action.claim.ownerId },
          select: { timezone: true, quietHoursStart: true, quietHoursEnd: true },
        });
        const availableAt = owner && isQuietHours(owner, now) ? quietHoursDeferral(owner, now) : now;

        const result = await prisma.$transaction(async (tx) => {
          // Re-check inside the transaction; complete/cancel may have raced us.
          const fresh = await tx.claimAction.findUnique({ where: { id: action.id } });
          if (!fresh || fresh.status !== "active" || !fresh.reminderEnabled || !fresh.nextReminderAt) {
            return null;
          }
          const dedupeKey = `action-reminder:${fresh.id}:${fresh.nextReminderAt.toISOString()}`;
          const outbox = await tx.notificationOutbox.upsert({
            where: { dedupeKey },
            create: {
              ownerId: action.claim.ownerId,
              claimId: action.claimId,
              actionId: fresh.id,
              dedupeKey,
              kind: "claim_action_reminder",
              payload: {
                actionId: fresh.id,
                claimId: fresh.claimId,
                title: fresh.title,
                category: fresh.category,
                dueAt: fresh.dueAt?.toISOString() ?? null,
                url: `/claims/${fresh.claimId}`,
              } as object,
              availableAt,
            },
            update: {},
          });
          const exhausted = fresh.reminderCount + 1 >= MAX_REMINDERS;
          await tx.claimAction.update({
            where: { id: fresh.id },
            data: {
              reminderCount: { increment: 1 },
              nextReminderAt: exhausted ? null : computeNextReminderAt(now),
            },
          });
          return outbox;
        });
        if (result) enqueued++;
      } catch (err) {
        logger.error({ err, actionId: action.id }, "claim reminder enqueue failed");
      }
    }
    return enqueued;
  } finally {
    running = false;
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
