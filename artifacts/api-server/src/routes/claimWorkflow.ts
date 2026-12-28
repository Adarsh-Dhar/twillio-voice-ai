import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import { ensureWorkflowInstance } from "../services/workflows/workflowEngine";
import { getWorkflowStatus, getWorkflowHistory } from "../services/workflows/workflowHistory";
import { findEscalations, prepareEscalations } from "../services/workflows/escalationEngine";
import { canTransition } from "../services/workflows/workflowTransitions";
import { recordClaimEvent } from "../services/events/claimEvents";
import { pauseSLA, resumeSLA } from "../services/workflows/slaManager";
import { enqueueWorkflowEvent } from "../services/workflows/workflowEventService";

// Mounted at /claims/:claimId/workflow — res.locals.claim set by parent.
// Workflow events are NEVER accepted from request bodies: they are produced
// internally and processed through the durable WorkflowEventOutbox.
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

/** Manual claim status transition — validated by the state machine. */
router.post("/transition", asyncHandler(async (req, res) => {
  const to = String(req.body?.status ?? "");
  const claim = await prisma.claim.findUnique({ where: { id: res.locals.claim.id }, select: { status: true } });
  if (!claim) { res.status(404).json({ error: "Claim not found" }); return; }
  const result = canTransition(claim.status, to, "user");
  if (!result.allowed) { res.status(409).json({ error: result.reason }); return; }

  await prisma.$transaction(async (tx) => {
    await tx.claim.update({ where: { id: res.locals.claim.id }, data: { status: to } });
    await recordClaimEvent({
      claimId: res.locals.claim.id, type: "status_change",
      summary: `Status: ${claim.status} → ${to}`,
      data: { source: "user", transition: req.body?.reason ?? null },
    }, tx).catch(() => {});
    // Mirror consequential manual transitions into the durable event pipeline
    // so workflow steps and SLAs advance consistently.
    if (to === "submitted") {
      await enqueueWorkflowEvent(tx, {
        claimId: res.locals.claim.id,
        type: "claim.submitted",
        source: "user",
        idempotencyKey: `claim.submitted:${res.locals.claim.id}:${Date.now()}`,
        payload: { via: "manual_transition" },
      });
    } else if (to === "closed") {
      await enqueueWorkflowEvent(tx, {
        claimId: res.locals.claim.id,
        type: "claim.closed",
        source: "user",
        idempotencyKey: `claim.closed:${res.locals.claim.id}:${Date.now()}`,
      });
    }
  });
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

/** SLA clock controls — always scoped to the current claim. */
router.post("/slas/:slaId/pause", asyncHandler(async (req, res) => {
  const result = await pauseSLA(res.locals.claim.id, String(req.params.slaId));
  if (result.count === 0) { res.status(404).json({ error: "SLA clock not found or not running" }); return; }
  res.json({ status: "paused" });
}, "Failed to pause SLA"));

router.post("/slas/:slaId/resume", asyncHandler(async (req, res) => {
  const clock = await resumeSLA(res.locals.claim.id, String(req.params.slaId));
  if (!clock) { res.status(404).json({ error: "SLA clock not found or not paused" }); return; }
  res.json({ status: "resumed" });
}, "Failed to resume SLA"));

export default router;
