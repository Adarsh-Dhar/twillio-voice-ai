import { Router, type IRouter } from "express";
import { prisma, Prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import { scheduleReadinessReassessment } from "../services/readiness/readinessEngine";
import { enqueueWorkflowEvent } from "../services/workflows/workflowEventService";

// Mounted at /claims/:claimId/evidence — res.locals.claim is set by the parent router.
const router: IRouter = Router({ mergeParams: true });

const EVIDENCE_STATUSES = ["missing", "requested", "uploaded", "verified", "rejected", "not_applicable"] as const;
type EvidenceStatus = (typeof EVIDENCE_STATUSES)[number];

type Tx = Prisma.TransactionClient;

const ownedRequirement = (claimId: string, id: unknown) =>
  prisma.claimEvidenceRequirement.findFirst({
    where: { id: String(id), claimId },
    include: {
      responsibleParty: { select: { id: true, role: true, name: true } },
      sourceFile: { select: { id: true, filename: true, mimeType: true } },
    },
  });

function createEvidenceEvent(tx: Tx, claimId: string, summary: string, data: Record<string, unknown>) {
  return tx.claimEvent.create({
    data: { claimId, type: "edit", summary, data: { source: "user", ...data } },
  });
}

/**
 * When every evidence requirement reaches a terminal-good state
 * (verified / not_applicable), emit the durable evidence.all_verified event.
 * Runs inside the caller's transaction — an enqueue failure rolls back the
 * evidence change rather than silently leaving the workflow inconsistent.
 * `triggerId` keeps the idempotency key unique per triggering requirement.
 */
async function maybeEmitAllVerified(tx: Tx, claimId: string, triggerId: string) {
  const outstanding = await tx.claimEvidenceRequirement.count({
    where: { claimId, status: { notIn: ["verified", "not_applicable"] } },
  });
  if (outstanding > 0) return;
  const total = await tx.claimEvidenceRequirement.count({ where: { claimId } });
  if (total === 0) return;
  await enqueueWorkflowEvent(tx, {
    claimId,
    type: "evidence.all_verified",
    source: "user",
    idempotencyKey: `evidence.all_verified:${claimId}:${triggerId}`,
    payload: { requirementCount: total },
  });
}

router.get("/", asyncHandler(async (_req, res) => {
  res.json(await prisma.claimEvidenceRequirement.findMany({
    where: { claimId: res.locals.claim.id },
    orderBy: { createdAt: "asc" },
    include: {
      responsibleParty: { select: { id: true, role: true, name: true } },
      sourceFile: { select: { id: true, filename: true, mimeType: true } },
    },
  }));
}, "Failed to load evidence requirements"));

router.patch("/:id", asyncHandler(async (req, res) => {
  const req0 = await ownedRequirement(res.locals.claim.id, req.params.id);
  if (!req0) { res.status(404).json({ error: "Requirement not found" }); return; }

  const data: Record<string, unknown> = {};
  if (typeof req.body?.title === "string" && req.body.title.trim()) data.title = req.body.title.trim().slice(0, 300);
  if (typeof req.body?.description === "string") data.description = req.body.description.slice(0, 5000) || null;
  if (req.body?.dueAt !== undefined) {
    if (req.body.dueAt === null || req.body.dueAt === "") {
      data.dueAt = null;
    } else {
      const d = new Date(req.body.dueAt);
      if (Number.isNaN(d.getTime())) { res.status(400).json({ error: "dueAt must be a valid date" }); return; }
      data.dueAt = d;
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
  if (typeof req.body?.reviewNotes === "string") data.reviewNotes = req.body.reviewNotes.slice(0, 5000) || null;
  if (req.body?.status !== undefined) {
    if (!EVIDENCE_STATUSES.includes(req.body.status)) { res.status(400).json({ error: "Unknown status" }); return; }
    // Manual status edits cannot skip the document-backed states.
    if (["verified", "uploaded"].includes(req.body.status) && !req0.sourceFileId) {
      res.status(409).json({ error: "Link a document before marking this uploaded or verified" }); return;
    }
    data.status = req.body.status;
    if (req.body.status === "verified") { data.verifiedAt = new Date(); data.verifiedBy = req.userId; }
    if (req.body.status !== "verified") { data.verifiedAt = null; data.verifiedBy = null; }
  }
  if (Object.keys(data).length === 0) { res.json(req0); return; }

  const claimId = res.locals.claim.id;
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.claimEvidenceRequirement.update({ where: { id: req0.id }, data });
    const audit = await createEvidenceEvent(tx, claimId, `Evidence requirement updated: ${row.title}`, {
      evidenceId: row.id, changes: Object.keys(data),
    });
    if (data.status === "verified" || data.status === "not_applicable") {
      await maybeEmitAllVerified(tx, claimId, audit.id);
    }
    return row;
  });
  if (data.status !== undefined) scheduleReadinessReassessment(claimId, "evidence.updated");
  res.json(updated);
}, "Failed to update evidence requirement"));

/** Approve an AI-proposed requirement so it can progress through the lifecycle. */
router.post("/:id/approve", asyncHandler(async (req, res) => {
  const req0 = await ownedRequirement(res.locals.claim.id, req.params.id);
  if (!req0) { res.status(404).json({ error: "Requirement not found" }); return; }
  if (req0.source !== "ai_proposed") { res.json(req0); return; }
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.claimEvidenceRequirement.update({
      where: { id: req0.id },
      data: { source: "user_confirmed" },
    });
    await createEvidenceEvent(tx, res.locals.claim.id, `Evidence requirement approved: ${row.title}`, { evidenceId: row.id });
    return row;
  });
  res.json(updated);
}, "Failed to approve evidence requirement"));

/** Attach an uploaded document. The document must belong to this claim or its linked policy. */
router.post("/:id/link-document", asyncHandler(async (req, res) => {
  const req0 = await ownedRequirement(res.locals.claim.id, req.params.id);
  if (!req0) { res.status(404).json({ error: "Requirement not found" }); return; }
  if (req0.source === "ai_proposed") {
    res.status(409).json({ error: "Approve this AI-proposed requirement before linking a document" }); return;
  }
  const sourceFileId = typeof req.body?.sourceFileId === "string" ? req.body.sourceFileId : null;
  if (!sourceFileId) { res.status(400).json({ error: "sourceFileId is required" }); return; }

  const claim = res.locals.claim;
  const file = await prisma.contactFile.findFirst({
    where: {
      id: sourceFileId,
      ownerId: req.userId!,
      OR: [{ claimId: claim.id }, ...(claim.policyId ? [{ policyId: claim.policyId }] : [])],
    },
    select: { id: true, filename: true },
  });
  if (!file) { res.status(404).json({ error: "Document not found on this claim or its policy" }); return; }

  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.claimEvidenceRequirement.update({
      where: { id: req0.id },
      data: { sourceFileId: file.id, status: "uploaded" satisfies EvidenceStatus },
    });
    await createEvidenceEvent(tx, claim.id, `Evidence linked: ${row.title} ← ${file.filename}`, {
      evidenceId: row.id, fileId: file.id,
    });
    return row;
  });
  scheduleReadinessReassessment(claim.id, "evidence.linked");
  res.json(updated);
}, "Failed to link document"));

/** Mark evidence verified — requires a linked document and a human reviewer. */
router.post("/:id/verify", asyncHandler(async (req, res) => {
  const claim = res.locals.claim;
  // Pre-checks preserve the HTTP error contract; the in-transaction re-check
  // guards against a concurrent mutation between read and write.
  const req0 = await ownedRequirement(claim.id, req.params.id);
  if (!req0) { res.status(404).json({ error: "Requirement not found" }); return; }
  if (!req0.sourceFileId) { res.status(409).json({ error: "Link a document before verifying" }); return; }
  const updated = await prisma.$transaction(async (tx) => {
    const req0 = await tx.claimEvidenceRequirement.findFirst({
      where: { id: String(req.params.id), claimId: claim.id },
    });
    if (!req0) throw new Error("Requirement not found");
    if (!req0.sourceFileId) throw new Error("A document must be linked before verification");
    const result = await tx.claimEvidenceRequirement.update({
      where: { id: req0.id },
      data: {
        status: "verified",
        verifiedAt: new Date(),
        verifiedBy: req.userId,
        reviewNotes: typeof req.body?.reviewNotes === "string"
          ? req.body.reviewNotes.slice(0, 5000)
          : req0.reviewNotes,
      },
    });
    const audit = await createEvidenceEvent(tx, claim.id, `Evidence verified: ${result.title}`, { evidenceId: result.id });
    await maybeEmitAllVerified(tx, claim.id, audit.id);
    return result;
  });
  scheduleReadinessReassessment(claim.id, "evidence.verified");
  res.json(updated);
}, "Failed to verify evidence"));

/** Reject submitted evidence — a reason is required. */
router.post("/:id/reject", asyncHandler(async (req, res) => {
  const req0 = await ownedRequirement(res.locals.claim.id, req.params.id);
  if (!req0) { res.status(404).json({ error: "Requirement not found" }); return; }
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  if (!reason) { res.status(400).json({ error: "A rejection reason is required" }); return; }
  const claimId = res.locals.claim.id;
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.claimEvidenceRequirement.update({
      where: { id: req0.id },
      data: { status: "rejected", reviewNotes: reason.slice(0, 5000), verifiedAt: null, verifiedBy: null },
    });
    await createEvidenceEvent(tx, claimId, `Evidence rejected: ${row.title}`, { evidenceId: row.id, reason });
    return row;
  });
  scheduleReadinessReassessment(claimId, "evidence.rejected");
  res.json(updated);
}, "Failed to reject evidence"));

router.post("/:id/not-applicable", asyncHandler(async (req, res) => {
  const req0 = await ownedRequirement(res.locals.claim.id, req.params.id);
  if (!req0) { res.status(404).json({ error: "Requirement not found" }); return; }
  const claimId = res.locals.claim.id;
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.claimEvidenceRequirement.update({
      where: { id: req0.id },
      data: {
        status: "not_applicable",
        verifiedAt: null,
        verifiedBy: null,
        ...(typeof req.body?.reviewNotes === "string" ? { reviewNotes: req.body.reviewNotes.slice(0, 5000) } : {}),
      },
    });
    const audit = await createEvidenceEvent(tx, claimId, `Evidence marked not applicable: ${row.title}`, { evidenceId: row.id });
    await maybeEmitAllVerified(tx, claimId, audit.id);
    return row;
  });
  scheduleReadinessReassessment(claimId, "evidence.not_applicable");
  res.json(updated);
}, "Failed to mark evidence not applicable"));

export default router;
