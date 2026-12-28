import { prisma } from "@workspace/db-prisma";
import { logger } from "../../lib/logger";
import { processWorkflowEvent } from "./workflowEngine";
import { isWorkflowEventSource, isWorkflowEventType } from "./workflowEventTypes";

/**
 * Workflow event worker. Claims pending WorkflowEventOutbox rows with
 * SELECT ... FOR UPDATE SKIP LOCKED (safe across multiple server instances),
 * then applies each event through the transactional workflow engine.
 *
 * Retries use exponential backoff; rows that exhaust MAX_ATTEMPTS move to
 * 'dead' for operator inspection rather than being silently dropped.
 */

const POLL_MS = Number(process.env.WORKFLOW_EVENT_POLL_MS ?? 5_000);
const BATCH = 20;
const MAX_ATTEMPTS = 8;
const STUCK_PROCESSING_MS = 5 * 60_000;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 30 * 60_000;

let timer: NodeJS.Timeout | null = null;
let running = false;

function backoffMs(attempts: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** Math.max(0, attempts - 1), MAX_BACKOFF_MS);
}

/**
 * Pure retry decision. `attempts` is the count AFTER claimBatch()'s
 * increment — i.e. the attempt that just failed. With MAX_ATTEMPTS = 8 the
 * schedule is 30s, 60s, 120s, 240s, 480s, 960s, 1920s(capped 30m), then dead.
 */
export function getWorkflowRetryDecision(attempts: number): { exhausted: boolean; backoffMs: number } {
  return {
    exhausted: attempts >= MAX_ATTEMPTS,
    backoffMs: backoffMs(attempts),
  };
}

interface OutboxRow {
  id: string;
  claimId: string;
  eventType: string;
  source: string;
  payload: unknown;
  attempts: number;
}

/** Recover rows stuck in 'processing' after a crash. */
async function recoverStuck(now: Date) {
  await prisma.$executeRaw`
    UPDATE "WorkflowEventOutbox"
    SET status = 'pending', "claimedAt" = NULL,
        "availableAt" = ${new Date(now.getTime() + BASE_BACKOFF_MS)},
        "lastError" = 'processing interrupted'
    WHERE status = 'processing'
      AND "claimedAt" < ${new Date(now.getTime() - STUCK_PROCESSING_MS)}
  `;
}

async function claimBatch(now: Date): Promise<OutboxRow[]> {
  return prisma.$transaction(async (tx) => {
    const selected = await tx.$queryRaw<{ id: string }[]>`
      SELECT id
      FROM "WorkflowEventOutbox"
      WHERE status IN ('pending', 'failed')
        AND "availableAt" <= ${now}
        AND attempts < ${MAX_ATTEMPTS}
      ORDER BY "availableAt" ASC
      LIMIT ${BATCH}
      FOR UPDATE SKIP LOCKED
    `;
    const ids = selected.map((r) => r.id);
    if (ids.length === 0) return [];
    await tx.workflowEventOutbox.updateMany({
      where: { id: { in: ids }, status: { in: ["pending", "failed"] } },
      data: { status: "processing", claimedAt: now, attempts: { increment: 1 } },
    });
    return tx.workflowEventOutbox.findMany({
      where: { id: { in: ids }, status: "processing" },
    });
  });
}

async function markProcessed(id: string) {
  await prisma.workflowEventOutbox.update({
    where: { id },
    data: { status: "processed", processedAt: new Date(), claimedAt: null, lastError: null },
  });
}

async function markFailed(row: OutboxRow, err: unknown, now: Date) {
  const message = err instanceof Error ? err.message.slice(0, 500) : "unknown";
  // claimBatch() already incremented attempts — row.attempts IS the attempt
  // number that just failed. Adding another +1 here was an off-by-one that
  // killed events one attempt early.
  const { exhausted, backoffMs: delay } = getWorkflowRetryDecision(row.attempts);
  await prisma.workflowEventOutbox.update({
    where: { id: row.id },
    data: exhausted
      ? { status: "dead", claimedAt: null, lastError: message }
      : {
          status: "failed",
          claimedAt: null,
          lastError: message,
          availableAt: new Date(now.getTime() + delay),
        },
  });
}

/**
 * A deferred event matched its step but was blocked (e.g. readiness not yet
 * ready, completion conditions unmet). It is rescheduled with the same
 * backoff/exhaustion policy as a failure — never silently marked processed.
 */
async function markDeferred(row: OutboxRow, reason: string, now: Date) {
  const message = `deferred: ${reason}`.slice(0, 500);
  const { exhausted, backoffMs: delay } = getWorkflowRetryDecision(row.attempts);
  await prisma.workflowEventOutbox.update({
    where: { id: row.id },
    data: exhausted
      ? { status: "dead", claimedAt: null, lastError: message }
      : {
          status: "failed",
          claimedAt: null,
          lastError: message,
          availableAt: new Date(now.getTime() + delay),
        },
  });
}

export async function runWorkflowEventTick(now = new Date()): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    await recoverStuck(now);
    const rows = await claimBatch(now);
    let processed = 0;
    for (const row of rows) {
      try {
        if (!isWorkflowEventType(row.eventType) || !isWorkflowEventSource(row.source)) {
          throw new Error(`invalid event type/source: ${row.eventType}/${row.source}`);
        }
        const result = await processWorkflowEvent({
          claimId: row.claimId,
          type: row.eventType,
          source: row.source as "user" | "verified" | "system" | "integration",
          data: (row.payload ?? undefined) as Record<string, unknown> | undefined,
        });
        if (result?.outcome === "deferred") {
          // Matched the active step but blocked — reschedule deliberately
          // instead of marking it processed and losing the event.
          await markDeferred(row, result.reason ?? "deferred", now);
          continue;
        }
        // "applied" and "ignored" are both terminal for this outbox row:
        // ignored events did not match the active step and will not apply
        // on retry either.
        await markProcessed(row.id);
        processed++;
      } catch (err) {
        logger.error({ err, outboxId: row.id, claimId: row.claimId, eventType: row.eventType }, "workflow event processing failed");
        await markFailed(row, err, now).catch(() => {});
      }
    }
    return processed;
  } finally {
    running = false;
  }
}

export function startWorkflowEventWorker(): void {
  if (timer) return;
  timer = setInterval(() => {
    runWorkflowEventTick().catch((err) => logger.error({ err }, "workflow event tick failed"));
  }, POLL_MS);
  timer.unref();
  logger.info({ pollMs: POLL_MS }, "workflow event worker started");
}

export function stopWorkflowEventWorker(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
