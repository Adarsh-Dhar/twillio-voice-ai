import { prisma, Prisma } from "@workspace/db-prisma";
import { recordClaimEvent } from "../events/claimEvents";
import { createExternalShare } from "./secureSharing";

/**
 * Document requests coordinate what an external party must supply.
 * Lifecycle: pending -> shared (link sent) -> fulfilled | expired | cancelled.
 */

export async function createDocumentRequest(opts: {
  claimId: string;
  partyId?: string | null;
  requirementId?: string | null;
  title: string;
  description?: string | null;
  documentType?: string | null;
  dueAt?: Date | null;
  requestedBy?: string;
}) {
  const request = await prisma.documentRequest.create({
    data: {
      claimId: opts.claimId,
      partyId: opts.partyId ?? null,
      requirementId: opts.requirementId ?? null,
      title: opts.title.slice(0, 300),
      description: opts.description?.slice(0, 5000) ?? null,
      documentType: opts.documentType ?? null,
      dueAt: opts.dueAt ?? null,
      requestedBy: opts.requestedBy ?? null,
    },
  });
  await recordClaimEvent({
    claimId: opts.claimId,
    type: "system",
    summary: `Document requested: ${request.title}`,
    data: { source: "coordination", documentRequestId: request.id, partyId: request.partyId },
  }).catch(() => {});
  return request;
}

export async function listDocumentRequests(claimId: string) {
  return prisma.documentRequest.findMany({
    where: { claimId },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
    include: {
      party: { select: { id: true, role: true, name: true, organization: true, email: true, emailAllowed: true, smsAllowed: true } },
      deliveries: {
        orderBy: { createdAt: "desc" },
        select: {
          id: true, channel: true, provider: true, status: true,
          recipientMasked: true, providerMessageId: true,
          attempts: true, lastError: true, sentAt: true, deliveredAt: true, createdAt: true,
        },
      },
    },
  });
}

/** Generate a secure upload link for a document request. Returns the raw token ONCE. */
export async function shareDocumentRequest(opts: {
  claimId: string;
  requestId: string;
  expiresInHours?: number;
}) {
  const request = await prisma.documentRequest.findFirst({
    where: { id: opts.requestId, claimId: opts.claimId },
  });
  if (!request) return null;
  if (request.status === "fulfilled" || request.status === "cancelled") return null;

  const { share, token, url } = await createExternalShare({
    claimId: opts.claimId,
    partyId: request.partyId,
    resourceType: "document_request",
    resourceId: request.id,
    permissions: "upload",
    purpose: `Upload: ${request.title}`,
    expiresInHours: opts.expiresInHours,
  });
  await prisma.documentRequest.update({
    where: { id: request.id },
    data: { status: "shared" },
  });
  return { request, share, token, url };
}

/** Fulfil a request with an uploaded file (called by the public share endpoint). */
export async function fulfillDocumentRequest(
  opts: {
    requestId: string;
    claimId: string;
    fileId: string;
  },
  tx?: Prisma.TransactionClient,
) {
  const db = tx ?? prisma;
  const request = await db.documentRequest.findFirst({
    where: { id: opts.requestId, claimId: opts.claimId },
  });
  if (!request) return null;
  const updated = await db.documentRequest.update({
    where: { id: request.id },
    data: { status: "fulfilled", sourceFileId: opts.fileId, fulfilledAt: new Date() },
  });
  // If linked to an evidence requirement code, mark matching requirement uploaded.
  if (request.requirementId) {
    await db.claimEvidenceRequirement.updateMany({
      where: { claimId: opts.claimId, code: request.requirementId, status: { in: ["missing", "requested"] } },
      data: { sourceFileId: opts.fileId, status: "uploaded" },
    }).catch(() => {});
  }
  // When running inside a caller's transaction, event recording is the
  // caller's responsibility after commit — a rolled-back fulfil must not
  // leave a "document received" audit event behind.
  if (!tx) {
    await recordClaimEvent({
      claimId: opts.claimId,
      type: "document_uploaded",
      summary: `Document received for request: ${request.title}`,
      data: { source: "external_share", documentRequestId: request.id, fileId: opts.fileId },
    }).catch(() => {});
  }
  return updated;
}

export async function cancelDocumentRequest(requestId: string, claimId: string) {
  return prisma.documentRequest.updateMany({
    where: { id: requestId, claimId, status: { in: ["pending", "shared"] } },
    data: { status: "cancelled" },
  });
}
