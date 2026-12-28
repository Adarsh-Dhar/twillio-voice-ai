import { prisma } from "@workspace/db-prisma";
import { logger } from "../../lib/logger";
import { sendPushToAccount } from "../push";
import { sendToAccount } from "../presence";

const POLL_MS = Number(process.env.NOTIFICATION_OUTBOX_POLL_MS ?? 15_000);
const BATCH = 25;
const MAX_ATTEMPTS = 5;
const STUCK_CLAIM_MS = 5 * 60_000;
const BASE_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 60 * 60_000;

let timer: NodeJS.Timeout | null = null;
let running = false;

interface OutboxRow {
  id: string;
  ownerId: string;
  kind: string;
  payload: unknown;
  attempts: number;
}

async function deliver(row: OutboxRow): Promise<boolean> {
  const payload = (row.payload ?? {}) as Record<string, unknown>;
  const title = typeof payload.title === "string" ? payload.title : "ClaimMate update";
  const body = typeof payload.body === "string" ? payload.body : title;

  // In-app delivery over the presence websocket.
  const wsDelivered = sendToAccount(row.ownerId, {
    type: "notification",
    kind: row.kind,
    payload,
  });

  // Web push for offline delivery. Absent subscriptions are not a failure —
  // the outbox row itself is the persistent in-app notification.
  const pushDelivered = await sendPushToAccount(row.ownerId, {
    title,
    body,
    url: typeof payload.url === "string" ? payload.url : undefined,
  }).catch((err) => {
    logger.error({ err, outboxId: row.id }, "push delivery failed");
    return false;
  });

  return wsDelivered || pushDelivered;
}

function backoffMs(attempts: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** Math.max(0, attempts - 1), MAX_BACKOFF_MS);
}

/** Claims pending outbox rows atomically so workers never double-send. */
export async function runOutboxTick(now = new Date()): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    // Recover rows stuck in 'sending' after a crash — keyed on claimedAt, not
    // createdAt, so a row that waited in queue isn't mistaken for interrupted.
    await prisma.$executeRaw`
      UPDATE "NotificationOutbox"
      SET status = 'failed', "claimedAt" = NULL,
          "availableAt" = ${new Date(now.getTime() + BASE_BACKOFF_MS)},
          "lastError" = 'delivery interrupted'
      WHERE status = 'sending' AND "claimedAt" < ${new Date(now.getTime() - STUCK_CLAIM_MS)}
    `;

    // Claim a batch in ONE transaction: SELECT ... FOR UPDATE SKIP LOCKED locks
    // the rows until the UPDATE commits, so no other worker can take them.
    const rows = await prisma.$transaction(async (tx) => {
      const selected = await tx.$queryRaw<{ id: string }[]>`
        SELECT id
        FROM "NotificationOutbox"
        WHERE status IN ('pending', 'failed')
          AND "availableAt" <= ${now}
          AND attempts < ${MAX_ATTEMPTS}
        ORDER BY "availableAt" ASC
        LIMIT ${BATCH}
        FOR UPDATE SKIP LOCKED
      `;
      const ids = selected.map((r) => r.id);
      if (ids.length === 0) return [];
      await tx.notificationOutbox.updateMany({
        where: { id: { in: ids }, status: { in: ["pending", "failed"] } },
        data: { status: "sending", claimedAt: now, attempts: { increment: 1 } },
      });
      return tx.notificationOutbox.findMany({
        where: { id: { in: ids }, status: "sending" },
      });
    });

    let delivered = 0;
    for (const row of rows) {
      try {
        const ok = await deliver(row);
        await prisma.notificationOutbox.update({
          where: { id: row.id },
          data: ok
            ? { status: "sent", sentAt: new Date(), claimedAt: null, lastError: null }
            : {
                status: "failed",
                claimedAt: null,
                lastError: "No delivery channel available",
                availableAt: new Date(now.getTime() + backoffMs(row.attempts + 1)),
              },
        });
        if (ok) delivered++;
      } catch (err) {
        logger.error({ err, outboxId: row.id }, "outbox delivery failed");
        await prisma.notificationOutbox.update({
          where: { id: row.id },
          data: {
            status: "failed",
            claimedAt: null,
            lastError: err instanceof Error ? err.message.slice(0, 500) : "unknown",
            availableAt: new Date(now.getTime() + backoffMs(row.attempts + 1)),
          },
        }).catch(() => {});
      }
    }
    return delivered;
  } finally {
    running = false;
  }
}

export function startOutboxWorker(): void {
  if (timer) return;
  timer = setInterval(() => {
    runOutboxTick().catch((err) => logger.error({ err }, "notification outbox tick failed"));
  }, POLL_MS);
  timer.unref();
  logger.info({ pollMs: POLL_MS }, "notification outbox worker started");
}

export function stopOutboxWorker(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
