import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import { getClaimCapabilities } from "../services/integrations/integrationManager";
import { syncClaimStatus } from "../services/integrations/sync/claimSync";
import { syncEligibility } from "../services/integrations/sync/eligibilitySync";
import { syncDocument } from "../services/integrations/sync/documentSync";
import { recordClaimEvent } from "../services/events/claimEvents";

// Mounted at /claims/:claimId/integrations — res.locals.claim set by parent.
const router: IRouter = Router({ mergeParams: true });

/** Capability matrix: which channels can actually reach this claim's insurer. */
router.get("/", asyncHandler(async (_req, res) => {
  const caps = await getClaimCapabilities(res.locals.claim.id);
  if (!caps) { res.status(404).json({ error: "Claim not found" }); return; }
  res.json(caps);
}, "Failed to load integration capabilities"));

/** External claim references + recent integration events for this claim. */
router.get("/references", asyncHandler(async (_req, res) => {
  const claimId = res.locals.claim.id;
  const [refs, events] = await Promise.all([
    prisma.externalClaimReference.findMany({
      where: { claimId },
      include: { integration: { select: { id: true, adapterKey: true, integrationType: true, status: true } } },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.integrationEvent.findMany({
      where: { claimId },
      orderBy: { receivedAt: "desc" },
      take: 50,
      select: { id: true, eventType: true, externalEventId: true, processingStatus: true, receivedAt: true, processedAt: true },
    }),
  ]);
  res.json({ references: refs, events });
}, "Failed to load integration references"));

router.post("/:integrationId/sync-status", asyncHandler(async (req, res) => {
  const result = await syncClaimStatus({
    claimId: res.locals.claim.id,
    integrationId: String(req.params.integrationId),
  });
  await recordClaimEvent({
    claimId: res.locals.claim.id,
    type: "system",
    summary: result.ok ? `Status synced via integration (${result.externalStatus ?? result.status})` : `Status sync failed: ${result.reason}`,
    data: { source: "integration", integrationId: req.params.integrationId, ...result },
  }).catch(() => {});
  res.status(result.ok ? 200 : 502).json(result);
}, "Status sync failed"));

router.post("/:integrationId/check-eligibility", asyncHandler(async (req, res) => {
  const result = await syncEligibility({
    claimId: res.locals.claim.id,
    integrationId: String(req.params.integrationId),
  });
  res.status(result.ok ? 200 : 502).json(result);
}, "Eligibility check failed"));

router.post("/:integrationId/upload-document", asyncHandler(async (req, res) => {
  const fileId = typeof req.body?.fileId === "string" ? req.body.fileId : "";
  if (!fileId) { res.status(400).json({ error: "fileId is required" }); return; }
  const file = await prisma.contactFile.findFirst({ where: { id: fileId, claimId: res.locals.claim.id } });
  if (!file) { res.status(404).json({ error: "Document not found on this claim" }); return; }
  const result = await syncDocument({
    claimId: res.locals.claim.id,
    integrationId: String(req.params.integrationId),
    fileId,
    documentType: typeof req.body?.documentType === "string" ? req.body.documentType : null,
  });
  res.status(result.ok ? 200 : 502).json(result);
}, "Document sync failed"));

export default router;
