import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../../lib/asyncHandler";
import { recordAdminAudit } from "../../lib/adminAudit";
import { parseRequirements } from "../../services/readiness/readinessTemplates";

// Mounted at /admin/readiness/templates — requirePlatformAdmin applied by parent.
// Published (active) templates are immutable: edits go through a new version.
const router: IRouter = Router();

const CATEGORIES = ["policy_eligibility", "documentation", "claim_information", "consistency", "submission_requirements"];
const SEVERITIES = ["blocker", "warning", "info"];

function cleanRequirements(raw: unknown) {
  return parseRequirements(raw).map((r) => ({
    ...r,
    category: CATEGORIES.includes(r.category) ? r.category : "documentation",
    severity: SEVERITIES.includes(r.severity) ? r.severity : "warning",
  }));
}

function parseDate(value: unknown): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? undefined : d;
}

router.get("/", asyncHandler(async (_req, res) => {
  res.json(await prisma.readinessTemplate.findMany({
    orderBy: [{ claimType: "asc" }, { version: "desc" }],
    take: 300,
    include: { insurerDirectory: { select: { id: true, displayName: true, legalName: true } }, _count: { select: { assessments: true } } },
  }));
}, "Failed to list readiness templates"));

router.post("/", asyncHandler(async (req, res) => {
  const requirements = cleanRequirements(req.body?.requirements);
  if (requirements.length === 0) { res.status(400).json({ error: "requirements must be a non-empty array of {code,title,category,severity}" }); return; }
  const effectiveFrom = parseDate(req.body?.effectiveFrom);
  const effectiveTo = parseDate(req.body?.effectiveTo);
  if (effectiveFrom === undefined || effectiveTo === undefined) { res.status(400).json({ error: "Invalid effectiveFrom/effectiveTo" }); return; }

  const template = await prisma.readinessTemplate.create({
    data: {
      claimType: typeof req.body?.claimType === "string" ? req.body.claimType.slice(0, 60) : null,
      jurisdiction: typeof req.body?.jurisdiction === "string" ? req.body.jurisdiction.slice(0, 100) : null,
      insurerDirectoryId: typeof req.body?.insurerDirectoryId === "string" ? req.body.insurerDirectoryId : null,
      policyProduct: typeof req.body?.policyProduct === "string" ? req.body.policyProduct.slice(0, 200) : null,
      requirements: requirements as unknown as object,
      version: 1,
      effectiveFrom: effectiveFrom ?? null,
      effectiveTo: effectiveTo ?? null,
      status: req.body?.publish === true ? "active" : "draft",
    },
  });
  await recordAdminAudit({
    actorId: req.userId ?? "unknown",
    action: req.body?.publish === true ? "readiness_template.publish" : "readiness_template.create",
    targetType: "ReadinessTemplate", targetId: template.id,
    detail: { claimType: template.claimType, version: template.version, requirements: requirements.length },
  }).catch(() => {});
  res.status(201).json(template);
}, "Failed to create readiness template"));

router.get("/:id", asyncHandler(async (req, res) => {
  const template = await prisma.readinessTemplate.findUnique({
    where: { id: String(req.params.id) },
    include: { insurerDirectory: { select: { id: true, displayName: true, legalName: true } } },
  });
  if (!template) { res.status(404).json({ error: "Template not found" }); return; }
  res.json(template);
}, "Failed to load readiness template"));

/** Edit a draft template. Active templates are immutable — create a new version. */
router.patch("/:id", asyncHandler(async (req, res) => {
  const existing = await prisma.readinessTemplate.findUnique({ where: { id: String(req.params.id) } });
  if (!existing) { res.status(404).json({ error: "Template not found" }); return; }
  if (existing.status === "active") {
    res.status(409).json({ error: "Published templates are immutable — POST /:id/new-version instead" });
    return;
  }
  const data: Record<string, unknown> = {};
  if (req.body?.requirements !== undefined) {
    const requirements = cleanRequirements(req.body.requirements);
    if (requirements.length === 0) { res.status(400).json({ error: "requirements must be a non-empty array" }); return; }
    data.requirements = requirements as unknown as object;
  }
  for (const k of ["claimType", "jurisdiction", "policyProduct"] as const) {
    if (req.body?.[k] !== undefined) data[k] = typeof req.body[k] === "string" ? req.body[k].slice(0, 200) : null;
  }
  if (req.body?.insurerDirectoryId !== undefined) data.insurerDirectoryId = typeof req.body.insurerDirectoryId === "string" ? req.body.insurerDirectoryId : null;
  const effectiveFrom = parseDate(req.body?.effectiveFrom);
  const effectiveTo = parseDate(req.body?.effectiveTo);
  if (effectiveFrom !== undefined) data.effectiveFrom = effectiveFrom;
  if (effectiveTo !== undefined) data.effectiveTo = effectiveTo;
  if (req.body?.status !== undefined) {
    if (!["draft", "active", "retired"].includes(String(req.body.status))) { res.status(400).json({ error: "Unknown status" }); return; }
    data.status = req.body.status;
  }
  const template = await prisma.readinessTemplate.update({ where: { id: existing.id }, data });
  await recordAdminAudit({
    actorId: req.userId ?? "unknown", action: "readiness_template.update",
    targetType: "ReadinessTemplate", targetId: template.id,
    detail: { fields: Object.keys(data) },
  }).catch(() => {});
  res.json(template);
}, "Failed to update readiness template"));

/** Publish a draft: activates it and retires other active versions in scope. */
router.post("/:id/publish", asyncHandler(async (req, res) => {
  const template = await prisma.readinessTemplate.findUnique({ where: { id: String(req.params.id) } });
  if (!template) { res.status(404).json({ error: "Template not found" }); return; }
  if (template.status === "retired") { res.status(409).json({ error: "Retired templates cannot be published" }); return; }
  const updated = await prisma.$transaction(async (tx) => {
    await tx.readinessTemplate.updateMany({
      where: {
        id: { not: template.id },
        status: "active",
        claimType: template.claimType,
        jurisdiction: template.jurisdiction,
        policyProduct: template.policyProduct,
        insurerDirectoryId: template.insurerDirectoryId,
      },
      data: { status: "retired" },
    });
    return tx.readinessTemplate.update({ where: { id: template.id }, data: { status: "active" } });
  });
  await recordAdminAudit({
    actorId: req.userId ?? "unknown", action: "readiness_template.publish",
    targetType: "ReadinessTemplate", targetId: template.id,
    detail: { claimType: template.claimType, version: template.version },
  }).catch(() => {});
  res.json(updated);
}, "Failed to publish readiness template"));

/** Clone a template into the next version (draft) for editing. */
router.post("/:id/new-version", asyncHandler(async (req, res) => {
  const existing = await prisma.readinessTemplate.findUnique({ where: { id: String(req.params.id) } });
  if (!existing) { res.status(404).json({ error: "Template not found" }); return; }
  const latest = await prisma.readinessTemplate.findFirst({
    where: {
      claimType: existing.claimType,
      jurisdiction: existing.jurisdiction,
      policyProduct: existing.policyProduct,
      insurerDirectoryId: existing.insurerDirectoryId,
    },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  const created = await prisma.readinessTemplate.create({
    data: {
      claimType: existing.claimType,
      jurisdiction: existing.jurisdiction,
      insurerDirectoryId: existing.insurerDirectoryId,
      policyProduct: existing.policyProduct,
      requirements: existing.requirements as object,
      version: (latest?.version ?? existing.version) + 1,
      effectiveFrom: existing.effectiveFrom,
      effectiveTo: existing.effectiveTo,
      status: "draft",
    },
  });
  await recordAdminAudit({
    actorId: req.userId ?? "unknown", action: "readiness_template.new_version",
    targetType: "ReadinessTemplate", targetId: created.id,
    detail: { fromId: existing.id, version: created.version },
  }).catch(() => {});
  res.status(201).json(created);
}, "Failed to create template version"));

router.post("/:id/retire", asyncHandler(async (req, res) => {
  const updated = await prisma.readinessTemplate.updateMany({
    where: { id: String(req.params.id), status: { not: "retired" } },
    data: { status: "retired" },
  });
  if (updated.count === 0) { res.status(404).json({ error: "Template not found or already retired" }); return; }
  await recordAdminAudit({
    actorId: req.userId ?? "unknown", action: "readiness_template.retire",
    targetType: "ReadinessTemplate", targetId: String(req.params.id),
  }).catch(() => {});
  res.json({ status: "retired" });
}, "Failed to retire readiness template"));

export default router;
