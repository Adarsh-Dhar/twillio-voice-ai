import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import {
  proposeClaimAction,
  approveClaimAction,
  completeClaimAction,
  cancelClaimAction,
  listClaimActions,
} from "../services/actions/actionService";

const CATEGORIES = [
  "document_submission", "insurer_follow_up", "hospital_follow_up", "appeal", "deadline", "other",
];
const STATUSES = ["proposed", "active", "completed", "cancelled", "blocked"];

// Mounted at /claims/:claimId/actions — res.locals.claim is set by the parent router.
const router: IRouter = Router({ mergeParams: true });

const ownedAction = (claimId: string, actionId: unknown) =>
  prisma.claimAction.findFirst({ where: { id: String(actionId), claimId } });

router.get("/", asyncHandler(async (_req, res) => {
  res.json(await listClaimActions(res.locals.claim.id));
}, "Failed to load actions"));

router.post("/", asyncHandler(async (req, res) => {
  const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
  if (!title) { res.status(400).json({ error: "title is required" }); return; }
  const category = CATEGORIES.includes(req.body?.category) ? req.body.category : "other";
  let dueAt: Date | null = null;
  if (req.body?.dueAt != null && req.body.dueAt !== "") {
    dueAt = new Date(req.body.dueAt);
    if (Number.isNaN(dueAt.getTime())) { res.status(400).json({ error: "dueAt must be a valid date" }); return; }
  }
  let responsiblePartyId: string | null = null;
  if (req.body?.responsiblePartyId) {
    const party = await prisma.claimParty.findFirst({
      where: { id: String(req.body.responsiblePartyId), claimId: res.locals.claim.id },
      select: { id: true },
    });
    if (!party) { res.status(404).json({ error: "Responsible party not found on this claim" }); return; }
    responsiblePartyId = party.id;
  }
  const { action } = await proposeClaimAction({
    claimId: res.locals.claim.id,
    title: title.slice(0, 500),
    description: typeof req.body?.description === "string" ? req.body.description.slice(0, 5000) : null,
    category,
    responsiblePartyId,
    dueAt,
    requiresApproval: false,
    sourceType: "user",
    actorId: req.userId,
  });
  res.status(201).json(action);
}, "Failed to create action"));

router.patch("/:actionId", asyncHandler(async (req, res) => {
  const action = await ownedAction(res.locals.claim.id, req.params.actionId);
  if (!action) { res.status(404).json({ error: "Action not found" }); return; }
  const data: Record<string, unknown> = {};
  if (typeof req.body?.title === "string" && req.body.title.trim()) data.title = req.body.title.trim().slice(0, 500);
  if (typeof req.body?.description === "string") data.description = req.body.description.slice(0, 5000);
  if (req.body?.dueAt !== undefined) {
    if (req.body.dueAt === null || req.body.dueAt === "") {
      data.dueAt = null;
      data.nextReminderAt = action.status === "active" && action.reminderEnabled ? null : action.nextReminderAt;
    } else {
      const d = new Date(req.body.dueAt);
      if (Number.isNaN(d.getTime())) { res.status(400).json({ error: "dueAt must be a valid date" }); return; }
      data.dueAt = d;
    }
  }
  if (typeof req.body?.reminderEnabled === "boolean") data.reminderEnabled = req.body.reminderEnabled;
  if (req.body?.status !== undefined) {
    if (!STATUSES.includes(req.body.status)) { res.status(400).json({ error: "Unknown status" }); return; }
    if (["completed", "cancelled"].includes(action.status) && req.body.status !== action.status) {
      res.status(409).json({ error: `Action is already ${action.status}` }); return;
    }
    data.status = req.body.status;
    if (req.body.status === "completed") { data.completedAt = new Date(); data.nextReminderAt = null; }
    if (req.body.status === "cancelled") data.nextReminderAt = null;
    if (req.body.status === "active" && action.status === "proposed") {
      data.approvedAt = new Date();
      data.approvedBy = req.userId;
    }
  }
  if (req.body?.responsiblePartyId !== undefined) {
    if (req.body.responsiblePartyId === null) {
      data.responsiblePartyId = null;
    } else {
      const party = await prisma.claimParty.findFirst({
        where: { id: String(req.body.responsiblePartyId), claimId: res.locals.claim.id },
        select: { id: true },
      });
      if (!party) { res.status(404).json({ error: "Responsible party not found on this claim" }); return; }
      data.responsiblePartyId = party.id;
    }
  }
  const updated = await prisma.claimAction.update({ where: { id: action.id }, data });
  if (Object.keys(data).length > 0) {
    await prisma.claimEvent.create({
      data: {
        claimId: res.locals.claim.id,
        type: "edit",
        summary: `Action updated: ${updated.title}`,
        data: { source: "user", actionId: updated.id, changes: Object.keys(data) },
      },
    });
  }
  res.json(updated);
}, "Failed to update action"));

for (const [verb, fn, past] of [
  ["approve", approveClaimAction, "approved"],
  ["complete", completeClaimAction, "completed"],
  ["cancel", cancelClaimAction, "cancelled"],
] as const) {
  router.post(`/:actionId/${verb}`, asyncHandler(async (req, res) => {
    const result = await fn(String(req.params.actionId), res.locals.claim.id, req.userId!);
    if (!result) { res.status(404).json({ error: "Action not found" }); return; }
    res.json(result.action);
    void past;
  }, `Failed to ${verb} action`));
}

export default router;
