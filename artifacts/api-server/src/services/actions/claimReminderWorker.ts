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

/** Defer delivery to the end of quiet hours (assumes a 6h quiet window cap). */
function quietHoursDeferral(account: { timezone: string | null; quietHoursStart: number | null; quietHoursEnd: number | null }, at: Date): Date {
  const end = account.quietHoursEnd ?? 8;
  const d = new Date(at);
  d.setHours(end, 0, 0, 0);
  if (d.getTime() <= at.getTime()) d.setDate(d.getDate() + 1);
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
