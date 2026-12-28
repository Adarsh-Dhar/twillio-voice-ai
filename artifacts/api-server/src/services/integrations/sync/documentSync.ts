import { prisma } from "@workspace/db-prisma";
import { mapDocumentForSubmission } from "../normalization/documentMapper";
import { recordIntegrationEvent } from "./claimSync";
import { getIntegrationForClaim } from "./integrationForClaim";
import { logger } from "../../../lib/logger";

/**
 * Document sync: submits a claim document through the integration's adapter
 * when the documentUpload capability exists. Unsupported integrations get an
 * explicit result — the document stays in the manual workflow.
 */
export async function syncDocument(opts: {
  claimId: string;
  integrationId: string;
  fileId: string;
  documentType?: string | null;
}): Promise<{ ok: boolean; reason?: string; reference?: string | null }> {
  const file = await prisma.contactFile.findFirst({
    where: { id: opts.fileId, claimId: opts.claimId },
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

  try {
    const result = await adapter.uploadDocument({
      claimId: opts.claimId,
      externalClaimId: ref?.externalClaimId ?? null,
      document: mapDocumentForSubmission({ id: file.id, filename: file.filename, mimeType: file.mimeType, documentType: file.documentType }),
      documentType: opts.documentType ?? file.documentType,
    });
    if (!result.supported) {
      return { ok: false, reason: result.reason ?? "unsupported" };
    }
    await recordIntegrationEvent({
      integrationId: integration.id,
      claimId: opts.claimId,
      eventType: "document_sync",
      payload: { fileId: file.id, filename: file.filename, result },
    });
    return { ok: true, reference: result.reference ?? null };
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "document sync failed");
    return { ok: false, reason: (err as Error).message };
  }
}
