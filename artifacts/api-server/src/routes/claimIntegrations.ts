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

/** Register/update an external claim reference (e.g. insurer portal claim number). */
router.post("/references", asyncHandler(async (req, res) => {
  const claimId = res.locals.claim.id;
  const externalClaimId = typeof req.body?.externalClaimId === "string" ? req.body.externalClaimId.trim() : "";
  const externalPolicyId = typeof req.body?.externalPolicyId === "string" ? req.body.externalPolicyId.trim() || null : null;
  const externalStatus = typeof req.body?.externalStatus === "string" ? req.body.externalStatus.trim() || null : null;
  if (!externalClaimId) { res.status(400).json({ error: "externalClaimId is required" }); return; }

  // Resolve integration: explicit, or first active integration for this insurer.
  let integrationId = typeof req.body?.integrationId === "string" ? req.body.integrationId : null;
  if (!integrationId) {
    const claim = await prisma.claim.findUnique({ where: { id: claimId }, include: { policy: { select: { insurerContactId: true, insurerDirectoryId: true } } } });
    const contactId = claim?.policy?.insurerContactId ?? claim?.contactId;
    const integration = await prisma.insurerIntegration.findFirst({
      where: {
        status: { not: "disabled" },
        OR: [
          ...(claim?.policy?.insurerDirectoryId ? [{ insurerDirectoryId: claim.policy.insurerDirectoryId }] : []),
          ...(contactId ? [{ insurerContactId: contactId }] : []),
        ],
      },
      orderBy: { updatedAt: "desc" },
    });
    if (!integration) { res.status(400).json({ error: "No insurer integration configured for this claim" }); return; }
    integrationId = integration.id;
  }

  const ref = await prisma.externalClaimReference.upsert({
    where: { integrationId_externalClaimId: { integrationId, externalClaimId } },
    create: { claimId, integrationId, externalClaimId, externalPolicyId, externalStatus },
    update: { externalPolicyId, externalStatus },
  });
  res.status(201).json({ reference: ref });
}, "Failed to save reference"));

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
  const claim = res.locals.claim;
  const file = await prisma.contactFile.findFirst({
    where: {
      id: fileId,
      OR: [{ claimId: claim.id }, ...(claim.policyId ? [{ policyId: claim.policyId }] : [])],
    },
  });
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
