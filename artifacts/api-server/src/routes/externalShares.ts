import { Router, type IRouter } from "express";
import multer from "multer";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import { checkUpload, MAX_FILE_BYTES } from "../services/contactFiles";
import { resolveShareToken, claimShareUse } from "../services/coordination/secureSharing";
import { fulfillDocumentRequest } from "../services/coordination/documentRequests";
import { scheduleReadinessReassessment } from "../services/readiness/readinessEngine";
import { recordClaimEvent } from "../services/events/claimEvents";
import { logger } from "../lib/logger";
import { generalRateLimit, writeRateLimit } from "../lib/rateLimit";

/**
 * PUBLIC router — mounted BEFORE auth. Access is gated entirely by the
 * high-entropy share token. A token exposes exactly one resource with exactly
 * one permission; it is never a path into the claim workspace.
 */
const router: IRouter = Router();
router.use(generalRateLimit);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1 } });

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const ALLOWED_MIME = ["application/pdf", "image/jpeg", "image/png", "text/plain", "text/csv", DOCX];

class ShareConsumedError extends Error {}
class RequestClosedError extends Error {}

async function loadShare(token: string) {
  const share = await resolveShareToken(token);
  if (!share) return null;
  return share;
}

/** Minimal public view of what the link is for. */
router.get("/:token", asyncHandler(async (req, res) => {
  const share = await loadShare(String(req.params.token));
  if (!share) { res.status(404).json({ error: "This link is invalid or has expired" }); return; }

  let title: string | null = null;
  let detail: string | null = null;
  if (share.resourceType === "document_request") {
    const request = await prisma.documentRequest.findUnique({
      where: { id: share.resourceId },
      select: { title: true, description: true, status: true, documentType: true },
    });
    title = request?.title ?? null;
    detail = request?.description ?? null;
  }
  res.json({
    resourceType: share.resourceType,
    permissions: share.permissions,
    purpose: share.purpose,
    title,
    detail,
    expiresAt: share.expiresAt,
    used: !!share.usedAt,
  });
}, "Failed to load share"));

/** Upload a document against a document_request share. */
router.post("/:token/upload", writeRateLimit, upload.single("file"), asyncHandler(async (req, res) => {
  const share = await loadShare(String(req.params.token));
  if (!share) { res.status(404).json({ error: "This link is invalid or has expired" }); return; }
  if (!share.permissions.includes("upload")) {
    res.status(403).json({ error: "This link does not allow uploads" }); return;
  }
  if (share.resourceType !== "document_request") {
    res.status(400).json({ error: "This link does not accept uploads" }); return;
  }

  const request = await prisma.documentRequest.findFirst({
    where: { id: share.resourceId, claimId: share.claimId },
  });
  if (!request || ["fulfilled", "cancelled", "expired"].includes(request.status)) {
    res.status(410).json({ error: "This document request is no longer open" }); return;
  }

  const check = checkUpload(req.file);
  if (!check.ok) { res.status(check.status).json({ error: check.error }); return; }
  if (!ALLOWED_MIME.includes(check.mimeType)) {
    res.status(400).json({ error: "Use PDF, Word (.docx), JPG, PNG, TXT or CSV" }); return;
  }

  const claim = await prisma.claim.findUnique({
    where: { id: share.claimId },
    select: { id: true, contactId: true, ownerId: true },
  });
  if (!claim) { res.status(404).json({ error: "Claim not found" }); return; }

  // Atomic single-use claim + file storage + request fulfilment in ONE
  // transaction: concurrent uploads cannot both succeed, and any failure
  // rolls back leaving the share usable.
  let uploadedFileId: string | null = null;
  try {
    await prisma.$transaction(async (tx) => {
      const claimed = await claimShareUse(tx, share.id);
      if (!claimed) throw new ShareConsumedError();

      // Re-verify the request is still open inside the transaction.
      const openRequest = await tx.documentRequest.findFirst({
        where: { id: share.resourceId, claimId: share.claimId },
      });
      if (!openRequest || ["fulfilled", "cancelled", "expired"].includes(openRequest.status)) {
        throw new RequestClosedError();
      }

      // The file is stored on the claim under the policyholder's account —
      // the external party never gets an account or workspace access.
      const file = await tx.contactFile.create({
        data: {
          ownerId: claim.ownerId,
          contactId: claim.contactId,
          claimId: claim.id,
          filename: check.filename,
          mimeType: check.mimeType,
          size: req.file!.size,
          data: new Uint8Array(req.file!.buffer),
          processingStatus: "uploaded",
        },
      });

      await fulfillDocumentRequest(
        { requestId: openRequest.id, claimId: claim.id, fileId: file.id },
        tx,
      );
      uploadedFileId = file.id;
    });
  } catch (err) {
    if (err instanceof ShareConsumedError || err instanceof RequestClosedError) {
      res.status(410).json({ error: "This link has already been used or the request is closed" });
      return;
    }
    throw err;
  }

  await recordClaimEvent({
    claimId: claim.id,
    type: "document_uploaded",
    summary: `External party uploaded document via secure link: ${request.title}`,
    data: { source: "external_share", shareId: share.id, fileId: uploadedFileId, documentRequestId: request.id },
  }).catch(() => {});
  scheduleReadinessReassessment(claim.id, "document.uploaded");

  res.status(201).json({ ok: true, message: "Document received. Thank you." });
}, "Upload failed"));

/** Minimal status view for claim_status shares with view permission. */
router.get("/:token/status", asyncHandler(async (req, res) => {
  const share = await loadShare(String(req.params.token));
  if (!share) { res.status(404).json({ error: "This link is invalid or has expired" }); return; }
  if (share.resourceType !== "claim_status" || !share.permissions.includes("view")) {
    res.status(403).json({ error: "This link does not allow status views" }); return;
  }
  const claim = await prisma.claim.findUnique({
    where: { id: share.claimId },
    select: { claimNumber: true, status: true, claimType: true, updatedAt: true },
  });
  if (!claim) { res.status(404).json({ error: "Claim not found" }); return; }
  res.json({ claimNumber: claim.claimNumber, status: claim.status, claimType: claim.claimType, updatedAt: claim.updatedAt });
}, "Failed to load status"));

export default router;
