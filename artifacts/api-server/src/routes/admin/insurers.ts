import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../../lib/asyncHandler";
import { recordAdminAudit } from "../../lib/adminAudit";

// Mounted at /admin/insurers — requirePlatformAdmin applied by parent router.
const router: IRouter = Router();

const STATUSES = ["active", "inactive", "merged"] as const;

router.get("/", asyncHandler(async (_req, res) => {
  res.json(await prisma.insurerDirectory.findMany({
    orderBy: { displayName: "asc" },
    include: { _count: { select: { integrations: true, policies: true, readinessTemplates: true } } },
  }));
}, "Failed to list insurers"));

router.post("/", asyncHandler(async (req, res) => {
  const legalName = typeof req.body?.legalName === "string" ? req.body.legalName.trim() : "";
  if (!legalName) { res.status(400).json({ error: "legalName is required" }); return; }
  const insurer = await prisma.insurerDirectory.create({
    data: {
      legalName: legalName.slice(0, 300),
      displayName: typeof req.body?.displayName === "string" ? req.body.displayName.slice(0, 300) : null,
      jurisdiction: typeof req.body?.jurisdiction === "string" ? req.body.jurisdiction.slice(0, 100) : null,
      organizationCode: typeof req.body?.organizationCode === "string" ? req.body.organizationCode.slice(0, 100) : null,
      website: typeof req.body?.website === "string" ? req.body.website.slice(0, 500) : null,
      status: "active",
    },
  });
  await recordAdminAudit({
    actorId: req.userId ?? "unknown", action: "insurer.create",
    targetType: "InsurerDirectory", targetId: insurer.id, detail: { legalName },
  }).catch(() => {});
  res.status(201).json(insurer);
}, "Failed to create insurer"));

router.patch("/:id", asyncHandler(async (req, res) => {
  const existing = await prisma.insurerDirectory.findUnique({ where: { id: String(req.params.id) } });
  if (!existing) { res.status(404).json({ error: "Insurer not found" }); return; }
  const data: Record<string, unknown> = {};
  for (const k of ["legalName", "displayName", "jurisdiction", "organizationCode", "website"] as const) {
    if (typeof req.body?.[k] === "string") data[k] = req.body[k].slice(0, k === "website" ? 500 : 300);
  }
  if (req.body?.status !== undefined) {
    if (!STATUSES.includes(req.body.status)) { res.status(400).json({ error: "Unknown status" }); return; }
    data.status = req.body.status;
  }
  const insurer = await prisma.insurerDirectory.update({ where: { id: existing.id }, data });
  await recordAdminAudit({
    actorId: req.userId ?? "unknown", action: "insurer.update",
    targetType: "InsurerDirectory", targetId: insurer.id,
    detail: { fields: Object.keys(data) },
  }).catch(() => {});
  res.json(insurer);
}, "Failed to update insurer"));

/** Retire an insurer — kept for historical referential integrity. */
router.post("/:id/retire", asyncHandler(async (req, res) => {
  const updated = await prisma.insurerDirectory.updateMany({
    where: { id: String(req.params.id), status: { not: "merged" } },
    data: { status: "inactive" },
  });
  if (updated.count === 0) { res.status(404).json({ error: "Insurer not found" }); return; }
  await recordAdminAudit({
    actorId: req.userId ?? "unknown", action: "insurer.retire",
    targetType: "InsurerDirectory", targetId: String(req.params.id),
  }).catch(() => {});
  res.json({ status: "inactive" });
}, "Failed to retire insurer"));

export default router;
