import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import {
  createIntegration,
  listIntegrations,
  getIntegration,
  updateIntegrationStatus,
  updateIntegrationConfiguration,
  rotateIntegrationCredential,
  supportedAdapterKeys,
} from "../services/integrations/integrationManager";
import { recordAdminAudit, AdminAuditError } from "../lib/adminAudit";

const router: IRouter = Router();

router.get("/", asyncHandler(async (_req, res) => {
  res.json(await listIntegrations());
}, "Failed to load integrations"));

router.get("/adapters", asyncHandler(async (_req, res) => {
  res.json({ adapters: supportedAdapterKeys() });
}, "Failed to load adapters"));

router.post("/", asyncHandler(async (req, res) => {
  try {
    // The privileged mutation and its audit entry commit atomically — an
    // audit failure rolls the integration creation back.
    const integration = await prisma.$transaction(async (tx) => {
      const created = await createIntegration({
        insurerDirectoryId: typeof req.body?.insurerDirectoryId === "string" ? req.body.insurerDirectoryId : null,
        insurerContactId: typeof req.body?.insurerContactId === "string" ? req.body.insurerContactId : null,
        integrationType: String(req.body?.integrationType ?? ""),
        adapterKey: String(req.body?.adapterKey ?? ""),
        environment: typeof req.body?.environment === "string" ? req.body.environment : undefined,
        capabilities: req.body?.capabilities && typeof req.body.capabilities === "object" ? req.body.capabilities : undefined,
        configuration: req.body?.configuration && typeof req.body.configuration === "object" ? req.body.configuration : null,
        credentialReference: typeof req.body?.credentialReference === "string" ? req.body.credentialReference : null,
        credentialType: typeof req.body?.credentialType === "string" ? req.body.credentialType : undefined,
      }, tx);
      await recordAdminAudit({
        actorId: req.userId ?? "unknown", action: "integration.create",
        targetType: "InsurerIntegration", targetId: created.id,
        detail: { adapterKey: created.adapterKey, integrationType: created.integrationType },
      }, tx).catch((err) => { throw new AdminAuditError(err); });
      return created;
    });
    res.status(201).json(integration);
  } catch (err) {
    if (err instanceof AdminAuditError) throw err;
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

/**
 * Update non-secret configuration only. Credential rotation is deliberately
 * NOT accepted here — it must go through a separate protected operation.
 */
router.patch("/:id", asyncHandler(async (req, res) => {
  // Reject any attempt to smuggle credential changes through this endpoint.
  if (
    req.body?.credentialReference !== undefined ||
    req.body?.credentialType !== undefined ||
    req.body?.credentials !== undefined
  ) {
    res.status(400).json({ error: "Credentials cannot be changed via this endpoint — use the credential rotation flow" });
    return;
  }
  try {
    const integration = await prisma.$transaction(async (tx) => {
      const updated = await updateIntegrationConfiguration(String(req.params.id), {
        insurerDirectoryId: req.body?.insurerDirectoryId === undefined ? undefined : (req.body.insurerDirectoryId === null ? null : String(req.body.insurerDirectoryId)),
        integrationType: req.body?.integrationType === undefined ? undefined : String(req.body.integrationType),
        adapterKey: req.body?.adapterKey === undefined ? undefined : String(req.body.adapterKey),
        environment: req.body?.environment === undefined ? undefined : String(req.body.environment),
        capabilities: req.body?.capabilities && typeof req.body.capabilities === "object" ? req.body.capabilities : undefined,
        configuration: req.body?.configuration === undefined ? undefined : (req.body.configuration === null ? null : (typeof req.body.configuration === "object" ? req.body.configuration : undefined)),
      }, tx);
      await recordAdminAudit({
        actorId: req.userId ?? "unknown", action: "integration.update",
        targetType: "InsurerIntegration", targetId: updated.id,
        detail: {
          adapterKey: updated.adapterKey,
          integrationType: updated.integrationType,
          environment: updated.environment,
        },
      }, tx).catch((err) => { throw new AdminAuditError(err); });
      return updated;
    });
    // InsurerIntegration carries no secret material — credentials live in the
    // separate IntegrationCredential model and are never returned here.
    res.json(integration);
  } catch (err) {
    if (err instanceof AdminAuditError) throw err;
    const msg = (err as Error).message;
    res.status(msg === "Integration not found" || msg === "insurerDirectoryId not found" ? 404 : 400).json({ error: msg });
  }
}, "Failed to update integration"));

/**
 * Credential rotation: accepts ONLY a new secret-manager reference, its
 * type and an optional expiry. Raw API keys/passwords are rejected by
 * validateCredentialReference. The actual secret must be rotated in the
 * external secret manager/provider first — ClaimMate only changes which
 * reference it uses. Returns metadata only, never the reference itself.
 */
router.post("/:id/credentials/rotate", asyncHandler(async (req, res) => {
  const credentialReference = req.body?.credentialReference;
  if (typeof credentialReference !== "string" || !credentialReference.trim()) {
    res.status(400).json({ error: "credentialReference is required (secret-manager pointer only)" });
    return;
  }
  // Reject anything that looks like a raw secret rather than a reference.
  if (/^[A-Za-z0-9+/=_-]{20,}$/.test(credentialReference.trim()) && !/^(env:|sm:\/\/)/.test(credentialReference.trim())) {
    res.status(400).json({ error: "Raw credential values are not accepted — provide a secret-manager reference (env:NAME or sm://path)" });
    return;
  }
  try {
    // Rotation and its audit entry share one transaction; the service locks
    // the parent integration row so concurrent rotations cannot interleave.
    const credential = await prisma.$transaction(async (tx) => {
      const rotated = await rotateIntegrationCredential(String(req.params.id), {
        credentialReference: credentialReference.trim(),
        credentialType: String(req.body?.credentialType ?? ""),
        expiresAt: req.body?.expiresAt ? new Date(req.body.expiresAt) : null,
      }, tx);
      await recordAdminAudit({
        actorId: req.userId ?? "unknown", action: "integration.credential.rotate",
        targetType: "InsurerIntegration", targetId: String(req.params.id),
        detail: { credentialType: rotated.credentialType, credentialId: rotated.id },
      }, tx).catch((err) => { throw new AdminAuditError(err); });
      return rotated;
    });
    res.status(201).json(credential);
  } catch (err) {
    if (err instanceof AdminAuditError) throw err;
    const msg = (err as Error).message;
    res.status(msg === "Integration not found" ? 404 : 400).json({ error: msg });
  }
}, "Failed to rotate credential"));

router.patch("/:id/status", asyncHandler(async (req, res) => {
  try {
    const integration = await prisma.$transaction(async (tx) => {
      const updated = await updateIntegrationStatus(String(req.params.id), String(req.body?.status ?? ""), tx);
      await recordAdminAudit({
        actorId: req.userId ?? "unknown", action: "integration.status",
        targetType: "InsurerIntegration", targetId: updated.id,
        detail: { status: updated.status },
      }, tx).catch((err) => { throw new AdminAuditError(err); });
      return updated;
    });
    res.json(integration);
  } catch (err) {
    if (err instanceof AdminAuditError) throw err;
    res.status(400).json({ error: (err as Error).message });
  }
}, "Failed to update integration status"));

export default router;
