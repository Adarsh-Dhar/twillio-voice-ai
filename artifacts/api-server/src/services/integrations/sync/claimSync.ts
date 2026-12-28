import { prisma, Prisma } from "@workspace/db-prisma";
import { createHash } from "crypto";
import { createAdapter } from "../integrationRegistry";
import { METHOD_CAPABILITY } from "../security/integrationPermissions";
import { getIntegrationForClaim } from "./integrationForClaim";
import { mapClaimPayload, mapExternalStatus } from "../normalization/statusMapper";
import { normalizeResponse } from "../normalization/responseMapper";
import { withRetry } from "./integrationRetries";
import { recordClaimEvent } from "../../events/claimEvents";
import { enqueueWorkflowEvent } from "../../workflows/workflowEventService";
import { logger } from "../../../lib/logger";

/**
 * Claim synchronization: pull external claim status through the adapter,
 * normalize it, persist ExternalClaimReference + an idempotent
 * IntegrationEvent, and record a claim event on status changes.
 *
 * The insurer network request happens BEFORE any database transaction is
 * opened; every resulting local write then commits atomically — a failure
 * anywhere rolls back the reference update, the integration event and the
 * workflow outbox entries together.
 */

type IntegrationDb = Prisma.TransactionClient | typeof prisma;

function payloadHash(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload ?? {})).digest("hex");
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: string }).code === "P2002"
  );
}

/**
 * Record an inbound integration event. Idempotent on
 * (integrationId, externalEventId) — safe across retries and concurrent
 * synchronization. Accepts a transaction client so the write commits with
 * the rest of the sync.
 */
export async function recordIntegrationEvent(
  db: IntegrationDb,
  opts: {
    integrationId: string;
    claimId?: string | null;
    eventType: string;
    externalEventId?: string | null;
    payload?: unknown;
  },
) {
  const client = db as typeof prisma;
  const hash = payloadHash(opts.payload);
  if (opts.externalEventId) {
    const existing = await client.integrationEvent.findUnique({
      where: {
        integrationId_externalEventId: {
          integrationId: opts.integrationId,
          externalEventId: opts.externalEventId,
        },
      },
    });
    if (existing) return { event: existing, duplicate: true };
  }
  try {
    const event = await client.integrationEvent.create({
      data: {
        integrationId: opts.integrationId,
        claimId: opts.claimId ?? null,
        eventType: opts.eventType,
        externalEventId: opts.externalEventId ?? null,
        payloadHash: hash,
        payload: normalizeResponse(opts.payload) as object,
        processingStatus: "received",
      },
    });
    return { event, duplicate: false };
  } catch (err) {
    // Concurrent sync recorded the same external event first — idempotent.
    if (opts.externalEventId && isUniqueViolation(err)) {
      const existing = await client.integrationEvent.findUnique({
        where: {
          integrationId_externalEventId: {
            integrationId: opts.integrationId,
            externalEventId: opts.externalEventId,
          },
        },
      });
      if (existing) return { event: existing, duplicate: true };
    }
    throw err;
  }
}

/**
 * Sync a claim's external status. Returns an explicit result — including
 * "unsupported" when the adapter lacks the capability.
 */
export async function syncClaimStatus(opts: {
  claimId: string;
  integrationId: string;
}): Promise<{ ok: boolean; status?: string; reason?: string; externalStatus?: string | null }> {
  const resolved = await getIntegrationForClaim(opts.claimId, opts.integrationId);
  if (!resolved.ok) return { ok: false, reason: resolved.reason };
  const { integration } = resolved;

  const ref = await prisma.externalClaimReference.findFirst({
    where: { claimId: opts.claimId, integrationId: integration.id },
  });
  const externalClaimId = ref?.externalClaimId ?? opts.claimId; // manual adapter uses claim id

  const adapter = createAdapter(integration.adapterKey, integration.insurerContactId ?? integration.id, {
    configuration: (integration.configuration as Record<string, unknown> | null) ?? null,
    credentialReference: integration.credentials[0]?.credentialReference ?? null,
  });
  if (!adapter) return { ok: false, reason: `unknown adapter: ${integration.adapterKey}` };

  const requiredCap = METHOD_CAPABILITY.getClaimStatus;
  if (!adapter.capabilities[requiredCap]) {
    return { ok: false, reason: `capability not supported: ${requiredCap}` };
  }
  if (!adapter.getClaimStatus) {
    return { ok: false, reason: "adapter does not implement getClaimStatus" };
  }

  // 1. Fetch the insurer response over the network — outside any DB
  //    transaction so we never hold locks during an external call.
  let result;
  try {
    result = await withRetry(() => adapter.getClaimStatus!(externalClaimId), { label: "getClaimStatus" });
  } catch (err) {
    logger.warn({ err: (err as Error).message, integrationId: integration.id }, "claim status sync request failed");
    await recordIntegrationEvent(prisma, {
      integrationId: integration.id,
      claimId: opts.claimId,
      eventType: "status_sync_error",
      payload: { error: (err as Error).message },
    }).catch(() => {});
    return { ok: false, reason: (err as Error).message };
  }

  if (!result.supported) {
    await recordIntegrationEvent(prisma, {
      integrationId: integration.id,
      claimId: opts.claimId,
      eventType: "status_sync",
      payload: result,
    }).catch(() => {});
    return { ok: false, reason: result.reason ?? "unsupported" };
  }

  // 2. Normalize everything before opening the transaction.
  const normalized = mapClaimPayload(result as unknown as Record<string, unknown>);
  const mappedStatus =
    normalized.status !== "unknown" ? normalized.status : mapExternalStatus(result.rawStatus);

  // Partner event ID when the adapter provides one; otherwise a stable
  // hash of the normalized poll response keeps retries idempotent.
  const partnerEventId =
    (result as { externalEventId?: string | null; eventId?: string | null }).externalEventId ??
    (result as { eventId?: string | null }).eventId ??
    null;
  const externalEventId = partnerEventId
    ? `evt-${partnerEventId}`
    : `poll-${createHash("sha256")
        .update(
          JSON.stringify({
            externalClaimId,
            rawStatus: result.rawStatus ?? null,
            status: result.status ?? null,
            mappedStatus,
            settlementAmount: normalized.settlementAmount,
            currency: normalized.currency,
          }),
        )
        .digest("hex")}`;

  // 3. Commit all local changes atomically.
  try {
    return await prisma.$transaction(async (tx) => {
      // Re-read the previous reference inside the transaction.
      const previous = await tx.externalClaimReference.findUnique({
        where: {
          integrationId_externalClaimId: {
            integrationId: integration.id,
            externalClaimId,
          },
        },
      });

      const previousMapped = previous?.externalStatus
        ? mapExternalStatus(previous.externalStatus)
        : null;
      const statusChanged = previousMapped !== mappedStatus;

      await tx.externalClaimReference.upsert({
        where: {
          integrationId_externalClaimId: {
            integrationId: integration.id,
            externalClaimId,
          },
        },
        create: {
          claimId: opts.claimId,
          integrationId: integration.id,
          externalClaimId,
          externalPolicyId: normalized.externalClaimId || null,
          externalStatus: result.rawStatus ?? mappedStatus,
          lastSynchronizedAt: new Date(),
        },
        update: {
          externalStatus: result.rawStatus ?? mappedStatus,
          lastSynchronizedAt: new Date(),
        },
      });

      const recorded = await recordIntegrationEvent(tx, {
        integrationId: integration.id,
        claimId: opts.claimId,
        eventType: "status_sync",
        externalEventId,
        payload: result,
      });
      if (!recorded.duplicate) {
        await tx.integrationEvent.update({
          where: { id: recorded.event.id },
          data: { processingStatus: "processed", processedAt: new Date() },
        });
      }

      // Only real status transitions produce claim/workflow writes.
      if (!statusChanged || mappedStatus === "unknown") {
        return {
          ok: true,
          status: mappedStatus,
          externalStatus: result.rawStatus ?? mappedStatus,
        };
      }

      // Surface status changes on the claim timeline — an essential write,
      // so a failure rolls back the whole sync.
      await recordClaimEvent({
        claimId: opts.claimId,
        type: "system",
        summary: `Insurer status updated: ${
          previous?.externalStatus ?? "unknown"
        } → ${result.rawStatus ?? mappedStatus}`,
        data: {
          source: "integration",
          integrationId: integration.id,
          externalStatus: result.rawStatus ?? mappedStatus,
        },
      }, tx);

      const syncPayload = {
        integrationId: integration.id,
        externalClaimId,
        mappedStatus,
        rawStatus: result.rawStatus ?? null,
        settlementAmount: normalized.settlementAmount,
        currency: normalized.currency,
      };
      const idemBase = `${opts.claimId}:${integration.id}:${externalClaimId}:${mappedStatus}`;

      // Verified insurer status feeds the durable workflow pipeline. The
      // engine reads event.data.decision, so decision events carry the exact
      // canonical decision — never inferred downstream.
      if (mappedStatus === "submitted") {
        await enqueueWorkflowEvent(tx, {
          claimId: opts.claimId,
          type: "claim.submitted",
          source: "integration",
          idempotencyKey: `claim.submitted:${idemBase}`,
          payload: syncPayload,
        });
      } else if (mappedStatus === "under_review") {
        await enqueueWorkflowEvent(tx, {
          claimId: opts.claimId,
          type: "insurer.acknowledged",
          source: "integration",
          idempotencyKey: `insurer.acknowledged:${idemBase}`,
          payload: syncPayload,
        });
      } else if (["approved", "partially_approved", "rejected"].includes(mappedStatus)) {
        await enqueueWorkflowEvent(tx, {
          claimId: opts.claimId,
          type: "insurer.decision",
          source: "integration",
          idempotencyKey: `insurer.decision:${idemBase}`,
          payload: { ...syncPayload, decision: mappedStatus },
        });
      } else if (mappedStatus === "paid") {
        // Actual payment is distinct from approval — only an explicit paid
        // status confirms settlement, and never emits insurer.decision.
        await enqueueWorkflowEvent(tx, {
          claimId: opts.claimId,
          type: "settlement.received",
          source: "integration",
          idempotencyKey: `settlement.received:${opts.claimId}:${integration.id}:${externalClaimId}:paid`,
          payload: {
            integrationId: integration.id,
            paymentConfirmed: true,
            currency: normalized.currency,
          },
        });
      }

      return {
        ok: true,
        status: mappedStatus,
        externalStatus: result.rawStatus ?? mappedStatus,
      };
    });
  } catch (err) {
    logger.warn({ err: (err as Error).message, integrationId: integration.id }, "claim status sync commit failed");
    await recordIntegrationEvent(prisma, {
      integrationId: integration.id,
      claimId: opts.claimId,
      eventType: "status_sync_error",
      payload: { error: (err as Error).message },
    }).catch(() => {});
    return { ok: false, reason: (err as Error).message };
  }
}
