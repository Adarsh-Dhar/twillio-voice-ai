import { Router, type IRouter } from "express";
import multer from "multer";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import { checkUpload, MAX_FILE_BYTES } from "../services/contactFiles";
import { READABLE_MIME } from "../services/claimmate";
import {
  ACCESS_SCOPES,
  grantPartyAccess,
  revokePartyAccess,
  listPartyGrants,
} from "../services/coordination/partyPermissions";
import {
  createDocumentRequest,
  listDocumentRequests,
  shareDocumentRequest,
  cancelDocumentRequest,
} from "../services/coordination/documentRequests";
import { listShares, revokeShare } from "../services/coordination/secureSharing";
import { deliverOnPermittedChannels, documentDeliveryEnabled } from "../services/coordination/documentRequestDelivery";
import { getPartyResponsibilities } from "../services/coordination/partyDirectory";
import { getCoordinationTimeline } from "../services/coordination/coordinationTimeline";
import { planCoordination } from "../services/coordination/communicationPlanner";
import { recordClaimEvent } from "../services/events/claimEvents";

// Mounted at /claims/:claimId/coordination — res.locals.claim set by parent.
const router: IRouter = Router({ mergeParams: true });
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1 } });

const ownedParty = (claimId: string, id: unknown) =>
  prisma.claimParty.findFirst({ where: { id: String(id), claimId } });

// ── Automatic coordination approval ────────────────────────────────────────
// The background coordination worker only runs for claims where the owner has
// explicitly persisted approval. Approved copilot `coordinate_claim` actions
// remain a separate, per-action approval path.

router.get("/auto-approval", asyncHandler(async (_req, res) => {
  const claim = await prisma.claim.findUnique({
    where: { id: res.locals.claim.id },
    select: { autoCoordinationApprovedAt: true, autoCoordinationApprovedBy: true },
  });
  res.json({
    enabled: !!claim?.autoCoordinationApprovedAt,
    approvedAt: claim?.autoCoordinationApprovedAt ?? null,
    approvedBy: claim?.autoCoordinationApprovedBy ?? null,
  });
}, "Failed to load auto coordination approval"));

router.post("/auto-approval", asyncHandler(async (req, res) => {
  const claim = res.locals.claim;
  const enabled = req.body?.enabled === true;
  const updated = await prisma.claim.update({
    where: { id: claim.id },
    data: {
      autoCoordinationApprovedAt: enabled ? new Date() : null,
      autoCoordinationApprovedBy: enabled ? req.userId! : null,
    },
    select: { autoCoordinationApprovedAt: true, autoCoordinationApprovedBy: true },
  });
  await recordClaimEvent({
    claimId: claim.id,
    type: "edit",
    summary: enabled
      ? "Automatic coordination approved by policyholder"
      : "Automatic coordination approval revoked",
    data: { source: "user" },
  }).catch(() => {});
  res.json({
    enabled: !!updated.autoCoordinationApprovedAt,
    approvedAt: updated.autoCoordinationApprovedAt,
    approvedBy: updated.autoCoordinationApprovedBy,
  });
}, "Failed to update auto coordination approval"));

// ── Access grants ──────────────────────────────────────────────────────────

router.get("/grants", asyncHandler(async (_req, res) => {
  res.json(await listPartyGrants(res.locals.claim.id));
}, "Failed to load access grants"));

router.post("/grants", asyncHandler(async (req, res) => {
  const claim = res.locals.claim;
  const party = await ownedParty(claim.id, req.body?.partyId);
  if (!party) { res.status(404).json({ error: "Party not found on this claim" }); return; }
  const scope = String(req.body?.scope ?? "");
  if (!ACCESS_SCOPES.includes(scope as never)) {
    res.status(400).json({ error: `scope must be one of ${ACCESS_SCOPES.join(", ")}` }); return;
  }
  const expiresAt = typeof req.body?.expiresAt === "string" ? new Date(req.body.expiresAt) : null;
  if (expiresAt && Number.isNaN(expiresAt.getTime())) { res.status(400).json({ error: "expiresAt must be a valid date" }); return; }
  const grant = await grantPartyAccess({
    claimId: claim.id,
    partyId: party.id,
    accessType: ["view", "upload", "communicate"].includes(String(req.body?.accessType)) ? String(req.body.accessType) as never : "view",
    scope: scope as never,
    grantedBy: req.userId!,
    expiresAt,
  });
  await recordClaimEvent({
    claimId: claim.id, type: "edit",
    summary: `Access granted to ${party.name}: ${scope}`,
    data: { source: "user", grantId: grant.id, partyId: party.id, scope },
  }).catch(() => {});
  res.status(201).json(grant);
}, "Failed to grant access"));

router.post("/grants/:grantId/revoke", asyncHandler(async (req, res) => {
  const result = await revokePartyAccess(String(req.params.grantId), res.locals.claim.id);
  if (result.count === 0) { res.status(404).json({ error: "Grant not found or already revoked" }); return; }
  res.sendStatus(204);
}, "Failed to revoke access"));

// ── Document requests ──────────────────────────────────────────────────────

router.get("/requests", asyncHandler(async (_req, res) => {
  res.json(await listDocumentRequests(res.locals.claim.id));
}, "Failed to load document requests"));

router.post("/requests", asyncHandler(async (req, res) => {
  const claim = res.locals.claim;
  const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
  if (!title) { res.status(400).json({ error: "title is required" }); return; }
  let partyId: string | null = null;
  if (req.body?.partyId) {
    const party = await ownedParty(claim.id, req.body.partyId);
    if (!party) { res.status(404).json({ error: "Party not found on this claim" }); return; }
    partyId = party.id;
  }
  const dueAt = typeof req.body?.dueAt === "string" ? new Date(req.body.dueAt) : null;
  if (dueAt && Number.isNaN(dueAt.getTime())) { res.status(400).json({ error: "dueAt must be a valid date" }); return; }
  const request = await createDocumentRequest({
    claimId: claim.id,
    partyId,
    requirementId: typeof req.body?.requirementId === "string" ? req.body.requirementId : null,
    title,
    description: typeof req.body?.description === "string" ? req.body.description : null,
    documentType: typeof req.body?.documentType === "string" ? req.body.documentType : null,
    dueAt,
    requestedBy: req.userId,
  });
  res.status(201).json(request);
}, "Failed to create document request"));

/** Create a secure upload link for a request. The raw token is returned once. */
router.post("/requests/:id/share", asyncHandler(async (req, res) => {
  const result = await shareDocumentRequest({
    claimId: res.locals.claim.id,
    requestId: String(req.params.id),
    expiresInHours: typeof req.body?.expiresInHours === "number" ? req.body.expiresInHours : undefined,
  });
  if (!result) { res.status(404).json({ error: "Request not found or already closed" }); return; }
  await recordClaimEvent({
    claimId: res.locals.claim.id, type: "system",
    summary: `Secure upload link created for: ${result.request.title}`,
    data: { source: "user", documentRequestId: result.request.id },
  }).catch(() => {});
  res.status(201).json({ shareId: result.share.id, url: result.url, token: result.token, expiresAt: result.share.expiresAt });
}, "Failed to create share link"));

/**
 * Deliver an existing request's live share link over permitted channels.
 * Creates a fresh link when none exists so delivery never reuses a revoked one.
 */
router.post("/requests/:id/deliver", asyncHandler(async (req, res) => {
  const claim = res.locals.claim;
  if (!documentDeliveryEnabled()) {
    res.status(409).json({ error: "Document delivery is disabled (CLAIM_DOCUMENT_DELIVERY_ENABLED)" }); return;
  }
  const request = await prisma.documentRequest.findFirst({
    where: { id: String(req.params.id), claimId: claim.id },
    select: { id: true, partyId: true, status: true },
  });
  if (!request) { res.status(404).json({ error: "Request not found" }); return; }
  if (!request.partyId) { res.status(400).json({ error: "Request has no party to deliver to" }); return; }
  if (request.status === "fulfilled" || request.status === "cancelled") {
    res.status(409).json({ error: `Request is ${request.status}` }); return;
  }

  // Raw tokens are only returned at creation time, so delivery always mints a
  // fresh share and revokes the request's previous live shares — a retried or
  // re-sent link is never a stale or reused token.
  const fresh = await shareDocumentRequest({ claimId: claim.id, requestId: request.id });
  if (!fresh) { res.status(409).json({ error: "Could not create a fresh share link" }); return; }
  await prisma.externalShare.updateMany({
    where: {
      resourceType: "document_request",
      resourceId: request.id,
      id: { not: fresh.share.id },
      revokedAt: null,
    },
    data: { revokedAt: new Date() },
  });
  const results = await deliverOnPermittedChannels({
    requestId: request.id,
    claimId: claim.id,
    partyId: request.partyId,
    shareUrl: fresh.url,
    shareId: fresh.share.id,
    ownerId: req.userId,
  });
  res.json({ results, shareId: fresh.share.id, url: fresh.url, token: fresh.token });
}, "Failed to deliver document request"));

router.post("/requests/:id/cancel", asyncHandler(async (req, res) => {
  const result = await cancelDocumentRequest(String(req.params.id), res.locals.claim.id);
  if (result.count === 0) { res.status(404).json({ error: "Request not found or already closed" }); return; }
  res.sendStatus(204);
}, "Failed to cancel document request"));

// ── Shares ─────────────────────────────────────────────────────────────────

router.get("/shares", asyncHandler(async (_req, res) => {
  res.json(await listShares(res.locals.claim.id));
}, "Failed to load shares"));

router.post("/shares/:id/revoke", asyncHandler(async (req, res) => {
  const result = await revokeShare(String(req.params.id), res.locals.claim.id);
  if (result.count === 0) { res.status(404).json({ error: "Share not found or already revoked" }); return; }
  res.sendStatus(204);
}, "Failed to revoke share"));

// ── Party responsibilities & timeline ──────────────────────────────────────

router.get("/responsibilities", asyncHandler(async (_req, res) => {
  const responsibilities = await getPartyResponsibilities(res.locals.claim.id);
  res.json({ responsibilities, suggestions: planCoordination(responsibilities) });
}, "Failed to load party responsibilities"));

router.get("/timeline", asyncHandler(async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 100, 200);
  res.json(await getCoordinationTimeline(res.locals.claim.id, limit));
}, "Failed to load coordination timeline"));

// ── In-claim document upload by an authenticated user for a share flow ─────
// (used when the policyholder uploads on behalf; external parties use /share)

router.post("/requests/:id/upload", upload.single("file"), asyncHandler(async (req, res) => {
  const claim = res.locals.claim;
  const check = checkUpload(req.file);
  if (!check.ok) { res.status(check.status).json({ error: check.error }); return; }
  if (!READABLE_MIME.includes(check.mimeType)) {
    res.status(400).json({ error: "Use PDF, JPG, PNG, TXT or CSV" }); return;
  }
  const request = await prisma.documentRequest.findFirst({
    where: { id: String(req.params.id), claimId: claim.id },
  });
  if (!request) { res.status(404).json({ error: "Request not found" }); return; }
  const file = await prisma.contactFile.create({
    data: {
      ownerId: req.userId!,
      contactId: claim.contactId,
      claimId: claim.id,
      filename: check.filename,
      mimeType: check.mimeType,
      size: req.file!.size,
      data: new Uint8Array(req.file!.buffer),
      processingStatus: "uploaded",
    },
  });
  const { fulfillDocumentRequest } = await import("../services/coordination/documentRequests");
  const updated = await fulfillDocumentRequest({ requestId: request.id, claimId: claim.id, fileId: file.id });
  const { scheduleReadinessReassessment } = await import("../services/readiness/readinessEngine");
  scheduleReadinessReassessment(claim.id, "document.uploaded");
  res.status(201).json({ fileId: file.id, request: updated });
}, "Failed to upload document"));

export default router;
