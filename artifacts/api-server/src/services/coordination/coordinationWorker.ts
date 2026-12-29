import { prisma } from "@workspace/db-prisma";
import { logger } from "../../lib/logger";
import { executeCoordinationPlan, autoCoordinationEnabled } from "./coordinationExecutor";

const POLL_MS = Number(process.env.CLAIM_COORDINATION_POLL_MS ?? 15 * 60_000);
const BATCH = 25;

let timer: NodeJS.Timeout | null = null;

/**
 * Periodically auto-executes the coordination plan for claims that have
 * pending document requests old enough to share. Each claim is processed at
 * most once per tick; per-claim daily caps inside executeCoordinationPlan
 * bound the external side effects.
 */
export async function runCoordinationTick(now = new Date()): Promise<number> {
  if (!autoCoordinationEnabled()) return 0;
  const minAgeMs = Number(process.env.CLAIM_AUTO_SHARE_MIN_AGE_MINUTES ?? 60) * 60_000;
  const cutoff = new Date(now.getTime() - minAgeMs);

  const pending = await prisma.documentRequest.groupBy({
    by: ["claimId"],
    where: {
      status: "pending",
      partyId: { not: null },
      createdAt: { lte: cutoff },
      // The background worker only touches claims whose owner explicitly
      // persisted approval for automatic coordination.
      claim: { archivedAt: null, autoCoordinationApprovedAt: { not: null } },
    },
    _min: { createdAt: true },
    orderBy: { _min: { createdAt: "asc" } },
    take: BATCH,
  });

  let processed = 0;
  for (const { claimId } of pending) {
    try {
      await executeCoordinationPlan(claimId, { now, requirePersistedApproval: true });
      processed++;
    } catch (err) {
      logger.error({ err, claimId }, "coordination tick failed for claim");
    }
  }
  return processed;
}

export function startCoordinationWorker(): void {
  if (timer) return;
  timer = setInterval(() => {
    runCoordinationTick().catch((err) => logger.error({ err }, "coordination tick failed"));
  }, POLL_MS);
  timer.unref();
  logger.info({ pollMs: POLL_MS }, "claim coordination worker started");
}

export function stopCoordinationWorker(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
