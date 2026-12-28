import { prisma } from "@workspace/db-prisma";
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
 */

function payloadHash(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload ?? {})).digest("hex");
}

/** Record an inbound integration event. Idempotent on (integrationId, externalEventId). */
export async function recordIntegrationEvent(opts: {
  integrationId: string;
  claimId?: string | null;
  eventType: string;
  externalEventId?: string | null;
  payload?: unknown;
}) {
  const hash = payloadHash(opts.payload);
  if (opts.externalEventId) {
    const existing = await prisma.integrationEvent.findUnique({
      where: {
        integrationId_externalEventId: {
          integrationId: opts.integrationId,
          externalEventId: opts.externalEventId,
        },
      },
    });
    if (existing) return { event: existing, duplicate: true };
  }
  const event = await prisma.integrationEvent.create({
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

  try {
    const result = await withRetry(() => adapter.getClaimStatus!(externalClaimId), { label: "getClaimStatus" });
    if (!result.supported) {
      await recordIntegrationEvent({
        integrationId: integration.id, claimId: opts.claimId,
        eventType: "status_sync", payload: result,
      });
      return { ok: false, reason: result.reason ?? "unsupported" };
    }

    const normalized = mapClaimPayload(result as unknown as Record<string, unknown>);
    const mappedStatus = normalized.status !== "unknown" ? normalized.status : mapExternalStatus(result.rawStatus);

    await prisma.externalClaimReference.upsert({
      where: {
        integrationId_externalClaimId: { integrationId: integration.id, externalClaimId },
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

    const { event, duplicate } = await recordIntegrationEvent({
      integrationId: integration.id,
      claimId: opts.claimId,
      eventType: "status_sync",
      externalEventId: `sync-${externalClaimId}-${Date.now()}`,
      payload: result,
    });
    await prisma.integrationEvent.update({
      where: { id: event.id },
      data: { processingStatus: "processed", processedAt: new Date() },
    });

    // Surface status changes on the claim timeline.
    const previousMapped = ref?.externalStatus ? mapExternalStatus(ref.externalStatus) : null;
    const statusChanged = !ref || previousMapped !== mappedStatus;
    if (ref?.externalStatus && ref.externalStatus !== (result.rawStatus ?? mappedStatus)) {
      await recordClaimEvent({
        claimId: opts.claimId,
        type: "system",
        summary: `Insurer status updated: ${ref.externalStatus} → ${result.rawStatus ?? mappedStatus}`,
        data: { source: "integration", integrationId: integration.id, externalStatus: result.rawStatus ?? mappedStatus },
      }).catch(() => {});
    }

    // Verified insurer status feeds the durable workflow pipeline. Only real
    // status transitions emit events — repeated syncs of the same status are
    // idempotent via the outbox key.
    if (statusChanged && mappedStatus !== "unknown") {
      const eventType =
        mappedStatus === "under_review" ? "insurer.acknowledged"
        : ["approved", "partially_approved", "rejected"].includes(mappedStatus) ? "insurer.decision"
        : mappedStatus === "submitted" ? "claim.submitted"
        : null;
      if (eventType) {
        await enqueueWorkflowEvent(prisma, {
          claimId: opts.claimId,
          type: eventType,
          source: "integration",
          idempotencyKey: `${eventType}:${opts.claimId}:${integration.id}:${externalClaimId}:${mappedStatus}`,
          payload: {
            integrationId: integration.id,
            externalClaimId,
            mappedStatus,
            rawStatus: result.rawStatus ?? null,
            settlementAmount: normalized.settlementAmount,
            currency: normalized.currency,
          },
        }).catch((err) => logger.warn({ err, claimId: opts.claimId }, "workflow event enqueue failed"));
      }
      if (["approved", "partially_approved"].includes(mappedStatus) && normalized.settlementAmount) {
        await enqueueWorkflowEvent(prisma, {
          claimId: opts.claimId,
          type: "settlement.received",
          source: "integration",
          idempotencyKey: `settlement.received:${opts.claimId}:${integration.id}:${externalClaimId}:${normalized.settlementAmount}`,
          payload: { integrationId: integration.id, settlementAmount: normalized.settlementAmount, currency: normalized.currency },
        }).catch(() => {});
      }
    }

    return { ok: true, status: mappedStatus, externalStatus: result.rawStatus ?? mappedStatus };
  } catch (err) {
    logger.warn({ err: (err as Error).message, integrationId: integration.id }, "claim status sync failed");
    await recordIntegrationEvent({
      integrationId: integration.id, claimId: opts.claimId,
      eventType: "status_sync_error",
      payload: { error: (err as Error).message },
    }).catch(() => {});
    return { ok: false, reason: (err as Error).message };
  }
}
