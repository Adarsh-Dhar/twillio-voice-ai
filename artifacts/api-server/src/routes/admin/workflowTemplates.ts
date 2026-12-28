import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../../lib/asyncHandler";
import { recordAdminAudit } from "../../lib/adminAudit";

// Mounted at /admin/workflows — requirePlatformAdmin applied by parent router.
// Published (active) workflow definitions are immutable: changes require a
// new version so in-flight instances keep a stable definition.
const router: IRouter = Router();

interface StepInput {
  stepCode: string;
  name: string;
  sequence: number;
  triggerType?: string | null;
  completionConditions?: unknown;
  requiredActions?: unknown;
  slaHours?: number | null;
}

function cleanSteps(raw: unknown): StepInput[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const steps = raw.slice(0, 50).map((s, i) => {
    const o = (s ?? {}) as Record<string, unknown>;
    return {
      stepCode: String(o.stepCode ?? "").trim().slice(0, 100),
      name: String(o.name ?? "").trim().slice(0, 300),
      sequence: typeof o.sequence === "number" && Number.isFinite(o.sequence) ? Math.floor(o.sequence) : i + 1,
      triggerType: typeof o.triggerType === "string" && o.triggerType ? o.triggerType.slice(0, 100) : null,
      completionConditions: o.completionConditions && typeof o.completionConditions === "object" ? o.completionConditions : null,
      requiredActions: o.requiredActions && typeof o.requiredActions === "object" ? o.requiredActions : null,
      slaHours: typeof o.slaHours === "number" && Number.isFinite(o.slaHours) && o.slaHours > 0 ? Math.floor(o.slaHours) : null,
    };
  }).filter((s) => s.stepCode && s.name);
  const codes = new Set(steps.map((s) => s.stepCode));
  if (codes.size !== steps.length) return null;
  return steps.sort((a, b) => a.sequence - b.sequence);
}

router.get("/", asyncHandler(async (_req, res) => {
  res.json(await prisma.workflowDefinition.findMany({
    orderBy: [{ claimType: "asc" }, { version: "desc" }],
    take: 200,
    include: {
      steps: { orderBy: { sequence: "asc" } },
      _count: { select: { instances: true } },
    },
  }));
}, "Failed to list workflow definitions"));

router.post("/", asyncHandler(async (req, res) => {
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (!name) { res.status(400).json({ error: "name is required" }); return; }
  const steps = cleanSteps(req.body?.steps);
  if (!steps) { res.status(400).json({ error: "steps must be a non-empty array with unique stepCode values" }); return; }

  const definition = await prisma.workflowDefinition.create({
    data: {
      name: name.slice(0, 300),
      claimType: typeof req.body?.claimType === "string" ? req.body.claimType.slice(0, 60) : null,
      jurisdiction: typeof req.body?.jurisdiction === "string" ? req.body.jurisdiction.slice(0, 100) : null,
      insurerId: typeof req.body?.insurerId === "string" ? req.body.insurerId : null,
      policyProduct: typeof req.body?.policyProduct === "string" ? req.body.policyProduct.slice(0, 200) : null,
      version: 1,
      status: req.body?.publish === true ? "active" : "draft",
      steps: {
        create: steps.map((s) => ({
          stepCode: s.stepCode, name: s.name, sequence: s.sequence,
          triggerType: s.triggerType, completionConditions: s.completionConditions as object | undefined,
          requiredActions: s.requiredActions as object | undefined, slaHours: s.slaHours,
        })),
      },
    },
    include: { steps: { orderBy: { sequence: "asc" } } },
  });
  await recordAdminAudit({
    actorId: req.userId ?? "unknown",
    action: req.body?.publish === true ? "workflow_template.publish" : "workflow_template.create",
    targetType: "WorkflowDefinition", targetId: definition.id,
    detail: { name: definition.name, claimType: definition.claimType, steps: steps.length },
  }).catch(() => {});
  res.status(201).json(definition);
}, "Failed to create workflow definition"));

router.get("/:id", asyncHandler(async (req, res) => {
  const definition = await prisma.workflowDefinition.findUnique({
    where: { id: String(req.params.id) },
    include: {
      steps: { orderBy: { sequence: "asc" } },
      _count: { select: { instances: true } },
    },
  });
  if (!definition) { res.status(404).json({ error: "Workflow definition not found" }); return; }
  res.json(definition);
}, "Failed to load workflow definition"));

/** Edit a draft definition (replace steps wholesale). Active = immutable. */
router.patch("/:id", asyncHandler(async (req, res) => {
  const existing = await prisma.workflowDefinition.findUnique({ where: { id: String(req.params.id) } });
  if (!existing) { res.status(404).json({ error: "Workflow definition not found" }); return; }
  if (existing.status === "active") {
    res.status(409).json({ error: "Published workflows are immutable — POST /:id/new-version instead" });
    return;
  }
  const data: Record<string, unknown> = {};
  if (typeof req.body?.name === "string" && req.body.name.trim()) data.name = req.body.name.trim().slice(0, 300);
  for (const k of ["claimType", "jurisdiction", "insurerId", "policyProduct"] as const) {
    if (req.body?.[k] !== undefined) data[k] = typeof req.body[k] === "string" ? req.body[k].slice(0, 200) : null;
  }
  let steps: StepInput[] | null = null;
  if (req.body?.steps !== undefined) {
    steps = cleanSteps(req.body.steps);
    if (!steps) { res.status(400).json({ error: "steps must be a non-empty array with unique stepCode values" }); return; }
  }
  const updated = await prisma.$transaction(async (tx) => {
    if (steps) {
      await tx.workflowStep.deleteMany({ where: { workflowDefinitionId: existing.id } });
      for (const s of steps) {
        await tx.workflowStep.create({
          data: {
            workflowDefinitionId: existing.id,
            stepCode: s.stepCode, name: s.name, sequence: s.sequence,
            triggerType: s.triggerType, completionConditions: s.completionConditions as object | undefined,
            requiredActions: s.requiredActions as object | undefined, slaHours: s.slaHours,
          },
        });
      }
    }
    return tx.workflowDefinition.update({ where: { id: existing.id }, data });
  });
  await recordAdminAudit({
    actorId: req.userId ?? "unknown", action: "workflow_template.update",
    targetType: "WorkflowDefinition", targetId: existing.id,
    detail: { fields: Object.keys(data), stepsReplaced: steps?.length ?? null },
  }).catch(() => {});
  res.json(await prisma.workflowDefinition.findUnique({
    where: { id: existing.id },
    include: { steps: { orderBy: { sequence: "asc" } } },
  }));
}, "Failed to update workflow definition"));

/** Publish a draft: retires other active versions with the same scope. */
router.post("/:id/publish", asyncHandler(async (req, res) => {
  const definition = await prisma.workflowDefinition.findUnique({ where: { id: String(req.params.id) } });
  if (!definition) { res.status(404).json({ error: "Workflow definition not found" }); return; }
  if (definition.status === "retired") { res.status(409).json({ error: "Retired definitions cannot be published" }); return; }
  const updated = await prisma.$transaction(async (tx) => {
    await tx.workflowDefinition.updateMany({
      where: {
        id: { not: definition.id },
        status: "active",
        claimType: definition.claimType,
        jurisdiction: definition.jurisdiction,
        insurerId: definition.insurerId,
        policyProduct: definition.policyProduct,
      },
      data: { status: "retired" },
    });
    return tx.workflowDefinition.update({ where: { id: definition.id }, data: { status: "active" } });
  });
  await recordAdminAudit({
    actorId: req.userId ?? "unknown", action: "workflow_template.publish",
    targetType: "WorkflowDefinition", targetId: definition.id,
    detail: { name: definition.name, claimType: definition.claimType, version: definition.version },
  }).catch(() => {});
  res.json(updated);
}, "Failed to publish workflow definition"));

/** Clone a definition (with steps) into the next version as a draft. */
router.post("/:id/new-version", asyncHandler(async (req, res) => {
  const existing = await prisma.workflowDefinition.findUnique({
    where: { id: String(req.params.id) },
    include: { steps: { orderBy: { sequence: "asc" } } },
  });
  if (!existing) { res.status(404).json({ error: "Workflow definition not found" }); return; }
  const latest = await prisma.workflowDefinition.findFirst({
    where: {
      claimType: existing.claimType,
      jurisdiction: existing.jurisdiction,
      insurerId: existing.insurerId,
      policyProduct: existing.policyProduct,
    },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  const created = await prisma.workflowDefinition.create({
    data: {
      name: existing.name,
      claimType: existing.claimType,
      jurisdiction: existing.jurisdiction,
      insurerId: existing.insurerId,
      policyProduct: existing.policyProduct,
      version: (latest?.version ?? existing.version) + 1,
      status: "draft",
      steps: {
        create: existing.steps.map((s) => ({
          stepCode: s.stepCode, name: s.name, sequence: s.sequence,
          triggerType: s.triggerType,
          completionConditions: s.completionConditions as object | undefined,
          requiredActions: s.requiredActions as object | undefined,
          slaHours: s.slaHours,
        })),
      },
    },
    include: { steps: { orderBy: { sequence: "asc" } } },
  });
  await recordAdminAudit({
    actorId: req.userId ?? "unknown", action: "workflow_template.new_version",
    targetType: "WorkflowDefinition", targetId: created.id,
    detail: { fromId: existing.id, version: created.version },
  }).catch(() => {});
  res.status(201).json(created);
}, "Failed to create workflow version"));

router.post("/:id/retire", asyncHandler(async (req, res) => {
  const updated = await prisma.workflowDefinition.updateMany({
    where: { id: String(req.params.id), status: { not: "retired" } },
    data: { status: "retired" },
  });
  if (updated.count === 0) { res.status(404).json({ error: "Definition not found or already retired" }); return; }
  await recordAdminAudit({
    actorId: req.userId ?? "unknown", action: "workflow_template.retire",
    targetType: "WorkflowDefinition", targetId: String(req.params.id),
  }).catch(() => {});
  res.json({ status: "retired" });
}, "Failed to retire workflow definition"));

export default router;
