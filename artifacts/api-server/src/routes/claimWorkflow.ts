import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import { ensureWorkflowInstance, processWorkflowEvent } from "../services/workflows/workflowEngine";
import { getWorkflowStatus, getWorkflowHistory } from "../services/workflows/workflowHistory";
import { findEscalations, prepareEscalations } from "../services/workflows/escalationEngine";
import { canTransition } from "../services/workflows/workflowTransitions";
import { recordClaimEvent } from "../services/events/claimEvents";

// Mounted at /claims/:claimId/workflow — res.locals.claim set by parent.
const router: IRouter = Router({ mergeParams: true });

router.get("/", asyncHandler(async (_req, res) => {
  res.json(await getWorkflowStatus(res.locals.claim.id));
}, "Failed to load workflow status"));

router.get("/history", asyncHandler(async (_req, res) => {
  res.json(await getWorkflowHistory(res.locals.claim.id));
}, "Failed to load workflow history"));

/** Ensure an instance exists and return it. */
router.post("/ensure", asyncHandler(async (_req, res) => {
  const instance = await ensureWorkflowInstance(res.locals.claim.id);
  res.json(instance);
}, "Failed to initialize workflow"));

/** Process a workflow event (normally fired internally by other services). */
router.post("/events", asyncHandler(async (req, res) => {
  const type = typeof req.body?.type === "string" ? req.body.type : null;
  if (!type) { res.status(400).json({ error: "type is required" }); return; }
  const instance = await processWorkflowEvent({
    claimId: res.locals.claim.id,
    type,
    source: ["user", "verified", "system", "integration"].includes(String(req.body?.source))
      ? String(req.body.source) as "user" | "verified" | "system" | "integration"
      : "user",
    data: req.body?.data ?? undefined,
  });
  res.json(instance);
}, "Failed to process workflow event"));

/** Manual claim status transition — validated by the state machine. */
router.post("/transition", asyncHandler(async (req, res) => {
  const to = String(req.body?.status ?? "");
  const claim = await prisma.claim.findUnique({ where: { id: res.locals.claim.id }, select: { status: true } });
  if (!claim) { res.status(404).json({ error: "Claim not found" }); return; }
  const result = canTransition(claim.status, to, "user");
  if (!result.allowed) { res.status(409).json({ error: result.reason }); return; }
  await prisma.claim.update({ where: { id: res.locals.claim.id }, data: { status: to } });
  await recordClaimEvent({
    claimId: res.locals.claim.id, type: "status_change",
    summary: `Status: ${claim.status} → ${to}`,
    data: { source: "user", transition: req.body?.reason ?? null },
  }).catch(() => {});
  res.json({ from: claim.status, to, status: "transitioned" });
}, "Failed to transition status"));

/** Escalation candidates (SLA breaches, overdue actions, blocked steps). */
router.get("/escalations", asyncHandler(async (_req, res) => {
  res.json({ escalations: await findEscalations(res.locals.claim.id) });
}, "Failed to load escalations"));

/** Propose escalation actions for approval. */
router.post("/escalations/prepare", asyncHandler(async (req, res) => {
  res.json(await prepareEscalations(res.locals.claim.id, req.userId!));
}, "Failed to prepare escalations"));

/** SLA clock controls. */
router.post("/slas/:slaId/pause", asyncHandler(async (req, res) => {
  const { pauseSLA } = await import("../services/workflows/slaManager");
  await pauseSLA(String(req.params.slaId));
  res.json({ status: "paused" });
}, "Failed to pause SLA"));

router.post("/slas/:slaId/resume", asyncHandler(async (req, res) => {
  const { resumeSLA } = await import("../services/workflows/slaManager");
  await resumeSLA(String(req.params.slaId));
  res.json({ status: "resumed" });
}, "Failed to resume SLA"));

export default router;
