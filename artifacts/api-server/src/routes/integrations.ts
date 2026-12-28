import { Router, type IRouter } from "express";
import { asyncHandler } from "../lib/asyncHandler";
import {
  createIntegration,
  listIntegrations,
  getIntegration,
  updateIntegrationStatus,
  supportedAdapterKeys,
} from "../services/integrations/integrationManager";
import { recordAdminAudit } from "../lib/adminAudit";

const router: IRouter = Router();

router.get("/", asyncHandler(async (_req, res) => {
  res.json(await listIntegrations());
}, "Failed to load integrations"));

router.get("/adapters", asyncHandler(async (_req, res) => {
  res.json({ adapters: supportedAdapterKeys() });
}, "Failed to load adapters"));

router.post("/", asyncHandler(async (req, res) => {
  try {
    const integration = await createIntegration({
      insurerDirectoryId: typeof req.body?.insurerDirectoryId === "string" ? req.body.insurerDirectoryId : null,
      insurerContactId: typeof req.body?.insurerContactId === "string" ? req.body.insurerContactId : null,
      integrationType: String(req.body?.integrationType ?? ""),
      adapterKey: String(req.body?.adapterKey ?? ""),
      environment: typeof req.body?.environment === "string" ? req.body.environment : undefined,
      capabilities: req.body?.capabilities && typeof req.body.capabilities === "object" ? req.body.capabilities : undefined,
      configuration: req.body?.configuration && typeof req.body.configuration === "object" ? req.body.configuration : null,
      credentialReference: typeof req.body?.credentialReference === "string" ? req.body.credentialReference : null,
      credentialType: typeof req.body?.credentialType === "string" ? req.body.credentialType : undefined,
    });
    await recordAdminAudit({
      actorId: req.userId ?? "unknown", action: "integration.create",
      targetType: "InsurerIntegration", targetId: integration.id,
      detail: { adapterKey: integration.adapterKey, integrationType: integration.integrationType },
    }).catch(() => {});
    res.status(201).json(integration);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
}, "Failed to create integration"));

router.get("/:id", asyncHandler(async (req, res) => {
  const integration = await getIntegration(String(req.params.id));
  if (!integration) { res.status(404).json({ error: "Integration not found" }); return; }
  // Never expose credential references' resolved secrets — only metadata.
  res.json({
    ...integration,
    credentials: integration.credentials.map((c) => ({
      id: c.id, credentialType: c.credentialType, status: c.status,
      expiresAt: c.expiresAt, lastRotatedAt: c.lastRotatedAt,
      // credentialReference is never returned — it reveals where secrets live.
    })),
  });
}, "Failed to load integration"));

router.patch("/:id/status", asyncHandler(async (req, res) => {
  try {
    const integration = await updateIntegrationStatus(String(req.params.id), String(req.body?.status ?? ""));
    await recordAdminAudit({
      actorId: req.userId ?? "unknown", action: "integration.status",
      targetType: "InsurerIntegration", targetId: integration.id,
      detail: { status: integration.status },
    }).catch(() => {});
    res.json(integration);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
}, "Failed to update integration status"));

export default router;
