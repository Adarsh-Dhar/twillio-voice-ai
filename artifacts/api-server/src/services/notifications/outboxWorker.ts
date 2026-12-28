import { prisma } from "@workspace/db-prisma";
import { logger } from "../../lib/logger";
import { sendPushToAccount } from "../push";
import { sendToAccount } from "../presence";

const POLL_MS = Number(process.env.NOTIFICATION_OUTBOX_POLL_MS ?? 15_000);
const BATCH = 25;
const MAX_ATTEMPTS = 5;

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

/** Claims pending outbox rows with FOR UPDATE SKIP LOCKED so workers never double-send. */
export async function runOutboxTick(now = new Date()): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    // Recover rows stuck in 'sending' after a crash (claimed >5min ago, never finished).
    await prisma.$executeRaw`
      UPDATE "NotificationOutbox"
      SET status = 'failed', "lastError" = 'delivery interrupted'
      WHERE status = 'sending' AND "createdAt" < ${new Date(now.getTime() - 5 * 60_000)}
    `;
    const rows = await prisma.$queryRaw<OutboxRow[]>`
      SELECT id, "ownerId", kind, payload, attempts
      FROM "NotificationOutbox"
      WHERE status IN ('pending', 'failed')
        AND "availableAt" <= ${now}
        AND attempts < ${MAX_ATTEMPTS}
      ORDER BY "availableAt" ASC
      LIMIT ${BATCH}
      FOR UPDATE SKIP LOCKED
    `;

    let delivered = 0;
    for (const row of rows) {
      try {
        // Claim the row atomically; another worker may have beaten us to it.
        const claimed = await prisma.$executeRaw`
          UPDATE "NotificationOutbox"
          SET status = 'sending', attempts = attempts + 1
          WHERE id = ${row.id} AND status IN ('pending', 'failed')
        `;
        if (claimed === 0) continue;

        const ok = await deliver({ ...row, attempts: row.attempts + 1 });
        await prisma.notificationOutbox.update({
          where: { id: row.id },
          data: ok
            ? { status: "sent", sentAt: new Date(), lastError: null }
            : { status: "failed", lastError: "No delivery channel available" },
        });
        if (ok) delivered++;
      } catch (err) {
        logger.error({ err, outboxId: row.id }, "outbox delivery failed");
        await prisma.notificationOutbox.update({
          where: { id: row.id },
          data: { status: "failed", lastError: err instanceof Error ? err.message.slice(0, 500) : "unknown" },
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
