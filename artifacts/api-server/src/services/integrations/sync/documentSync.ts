import { prisma } from "@workspace/db-prisma";
import { createHash } from "crypto";
import { mapDocumentForSubmission } from "../normalization/documentMapper";
import { recordIntegrationEvent } from "./claimSync";
import { getIntegrationForClaim } from "./integrationForClaim";
import { logger } from "../../../lib/logger";

/**
 * Document sync: submits a claim document through the integration's adapter
 * when the documentUpload capability exists. The backend verifies ownership,
 * loads the stored bytes, hashes them and hands them to the adapter — the
 * partner receives the actual document (or an approved secure reference),
 * never just a filename. Unsupported integrations get an explicit result.
 */
export async function syncDocument(opts: {
  claimId: string;
  integrationId: string;
  fileId: string;
  documentType?: string | null;
}): Promise<{ ok: boolean; reason?: string; reference?: string | null }> {
  // Ownership + claim scope: the file must belong to this claim (or its policy).
  const claim = await prisma.claim.findUnique({
    where: { id: opts.claimId },
    select: { id: true, policyId: true },
  });
  if (!claim) return { ok: false, reason: "claim not found" };

  const file = await prisma.contactFile.findFirst({
    where: {
      id: opts.fileId,
      OR: [
        { claimId: opts.claimId },
        ...(claim.policyId ? [{ policyId: claim.policyId }] : []),
      ],
    },
  });
  if (!file) return { ok: false, reason: "document not found on claim" };

  const resolved = await getIntegrationForClaim(opts.claimId, opts.integrationId);
  if (!resolved.ok) return { ok: false, reason: resolved.reason };
  const { integration } = resolved;

  const { createAdapter } = await import("../integrationRegistry");
  const adapter = createAdapter(integration.adapterKey, integration.insurerContactId ?? integration.id, {
    configuration: (integration.configuration as Record<string, unknown> | null) ?? null,
    credentialReference: integration.credentials[0]?.credentialReference ?? null,
  });
  if (!adapter?.uploadDocument || !adapter.capabilities.documentUpload) {
    return { ok: false, reason: "document upload not supported by this integration" };
  }

  const ref = await prisma.externalClaimReference.findFirst({
    where: { claimId: opts.claimId, integrationId: integration.id },
  });

  // Real bytes + integrity hash for the transfer.
  const content = Buffer.from(file.data);
  const sha256 = createHash("sha256").update(content).digest("hex");
  const idempotencyKey = `docsync:${opts.fileId}:${integration.id}`;

  try {
    const result = await adapter.uploadDocument({
      claimId: opts.claimId,
      externalClaimId: ref?.externalClaimId ?? null,
      document: {
        ...mapDocumentForSubmission({
          id: file.id, filename: file.filename, mimeType: file.mimeType,
          documentType: file.documentType, size: file.size, sha256,
        }),
        content,
      },
      documentType: opts.documentType ?? file.documentType,
      idempotencyKey,
    });
    if (!result.supported) {
      await recordIntegrationEvent(prisma, {
        integrationId: integration.id,
        claimId: opts.claimId,
        eventType: "document_sync_unsupported",
        payload: { fileId: file.id, filename: file.filename, reason: result.reason ?? "unsupported" },
      }).catch(() => {});
      return { ok: false, reason: result.reason ?? "unsupported" };
    }
    await recordIntegrationEvent(prisma, {
      integrationId: integration.id,
      claimId: opts.claimId,
      eventType: "document_sync",
      payload: { fileId: file.id, filename: file.filename, sha256, result },
    });
    return { ok: true, reference: result.reference ?? null };
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "document sync failed");
    await recordIntegrationEvent(prisma, {
      integrationId: integration.id,
      claimId: opts.claimId,
      eventType: "document_sync_error",
      payload: { fileId: file.id, filename: file.filename, error: (err as Error).message },
    }).catch(() => {});
    return { ok: false, reason: (err as Error).message };
  }
}
