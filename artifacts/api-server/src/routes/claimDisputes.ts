import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import {
  listDisputes,
  createDispute,
  getDispute,
  saveSettlementLineItems,
  listSettlementVersions,
  getSettlementVersion,
  DisputeValidationError,
} from "../services/disputes/disputeService";
import { analyzeRejection } from "../services/disputes/rejectionAnalyzer";
import { canTransition } from "../services/workflows/workflowTransitions";
import { enqueueWorkflowEvent } from "../services/workflows/workflowEventService";
import { parseSettlementItems } from "../services/disputes/settlementExtractor";
import { validateAppealDeadline, type DeadlineSourcePage } from "../services/disputes/appealDeadline";
import { proposeClaimAction } from "../services/actions/actionService";
import { generateAppealDraft } from "../services/disputes/appealGenerator";
import { createAppealDraft, listAppealDrafts, getAppealDraft, updateAppealDraft } from "../services/disputes/appealVersioning";

// Mounted at /claims/:claimId/disputes — res.locals.claim is set by the parent router.
const router: IRouter = Router({ mergeParams: true });

const ownedDispute = (claimId: string, disputeId: unknown) =>
  prisma.claimDispute.findFirst({ where: { id: String(disputeId), claimId } });

router.get("/", asyncHandler(async (_req, res) => {
  res.json(await listDisputes(res.locals.claim.id));
}, "Failed to load disputes"));

router.post("/", asyncHandler(async (req, res) => {
  const claim = res.locals.claim;
  let dispute;
  try {
    // Dispute record, timeline event, claim status and the durable workflow
    // event all commit in ONE transaction — the dispute can never exist
    // without the workflow being notified.
    dispute = await prisma.$transaction(async (tx) => {
      const created = await createDispute(claim.id, req.userId!, {
        type: String(req.body?.type ?? "other"),
        insurerReason: typeof req.body?.insurerReason === "string" ? req.body.insurerReason : null,
        claimedAmount: req.body?.claimedAmount != null ? String(req.body.claimedAmount) : null,
        offeredAmount: req.body?.offeredAmount != null ? String(req.body.offeredAmount) : null,
        currency: typeof req.body?.currency === "string" ? req.body.currency : null,
        deadlineAt: req.body?.deadlineAt ?? null,
        sourceDocumentId: req.body?.sourceDocumentId ?? null,
        policyClauseId: req.body?.policyClauseId ?? null,
      }, tx);
      await tx.claimEvent.create({
        data: { claimId: claim.id, type: "edit", summary: `Dispute recorded: ${created.type}`, data: { source: "user", disputeId: created.id } },
      });
      // Move the claim into the dispute status when the state machine allows.
      if (canTransition(claim.status, "dispute", "user").allowed) {
        await tx.claim.update({ where: { id: claim.id }, data: { status: "dispute" } });
        await tx.claimEvent.create({
          data: { claimId: claim.id, type: "status_change", summary: `Status: ${claim.status} → dispute`, data: { source: "user", disputeId: created.id } },
        });
      }
      await enqueueWorkflowEvent(tx, {
        claimId: claim.id,
        type: "claim.dispute_opened",
        source: "user",
        idempotencyKey: `claim.dispute_opened:${claim.id}:${created.id}`,
        payload: { disputeId: created.id, disputeType: created.type },
      });
      return created;
    });
  } catch (err) {
    if (err instanceof DisputeValidationError) { res.status(400).json({ error: err.message }); return; }
    throw err;
  }
  res.status(201).json(dispute);
}, "Failed to create dispute"));

// Claim-level appeal drafts must be registered before /:disputeId so "appeals" isn't taken as an id.
router.get("/appeals", asyncHandler(async (_req, res) => {
  res.json(await listAppealDrafts(res.locals.claim.id));
}, "Failed to load appeals"));

router.post("/appeals", asyncHandler(async (req, res) => {
  if (typeof req.body?.content !== "string" || !req.body.content.trim()) {
    res.status(400).json({ error: "content is required" }); return;
  }
  const draft = await createAppealDraft({
    claimId: res.locals.claim.id,
    disputeId: null,
    content: req.body.content,
    createdBy: "user",
  });
  res.status(201).json(draft);
}, "Failed to create appeal"));

router.get("/:disputeId", asyncHandler(async (req, res) => {
  const dispute = await getDispute(res.locals.claim.id, String(req.params.disputeId));
  if (!dispute) { res.status(404).json({ error: "Dispute not found" }); return; }
  res.json(dispute);
}, "Failed to load dispute"));

router.post("/:disputeId/analyze", asyncHandler(async (req, res) => {
  const dispute = await ownedDispute(res.locals.claim.id, req.params.disputeId);
  if (!dispute) { res.status(404).json({ error: "Dispute not found" }); return; }

  const claim = res.locals.claim;

  // Deadline extraction is verified ONLY against the selected source document's
  // own pages — never against the claim's AI summary or clause extracts.
  const sourceDocument = dispute.sourceDocumentId
    ? await prisma.contactFile.findFirst({
        where: {
          id: dispute.sourceDocumentId,
          claimId: claim.id,
          ownerId: claim.ownerId,
        },
        include: { pages: { orderBy: { pageNumber: "asc" } } },
      })
    : null;

  const sourcePages: DeadlineSourcePage[] = (sourceDocument?.pages ?? []).map((p) => ({
    documentId: sourceDocument!.id,
    pageNumber: p.pageNumber,
    text: p.textContent ?? "",
  }));

  const documentsText = sourceDocument
    ? [
        `DOCUMENT: ${sourceDocument.filename}`,
        ...sourcePages.map((p) => `PAGE ${p.pageNumber}:\n${p.text.slice(0, 20_000)}`),
      ].join("\n\n").slice(0, 60_000)
    : "";

  await prisma.claimDispute.update({ where: { id: dispute.id }, data: { status: "analyzing" } });
  try {
    const result = await analyzeRejection({
      claimSummary: `Claim ${claim.claimNumber ?? claim.id}: amount ${claim.claimAmount ?? "unknown"}, settled ${claim.settlementAmount ?? "unknown"}`,
      rejectionReason: dispute.insurerReason ?? null,
      documentsText: documentsText || (dispute.insurerReason ?? "No source document selected."),
    });

    // Auto-extract the appeal deadline. Only a quote verified verbatim on a
    // page of the selected source document populates deadlineAt. Everything
    // else is stored as a suggestion requiring explicit owner confirmation.
    const verdict = validateAppealDeadline({
      raw: result.appealDeadline ?? null,
      quote: result.appealDeadlineQuote ?? null,
      sourcePages: sourceDocument ? sourcePages : null,
    });
    const analysisPayload = {
      ...(result as object),
      ...(result.appealDeadline || result.appealDeadlineQuote
        ? {
            deadlineExtraction: {
              raw: result.appealDeadline ?? null,
              quote: result.appealDeadlineQuote ?? null,
              accepted: verdict.accepted,
              verified: verdict.verified,
              suggestedDeadlineAt: verdict.suggestedDeadlineAt?.toISOString() ?? null,
              sourceDocumentId: verdict.sourceDocumentId,
              sourcePage: verdict.sourcePage,
              reason: verdict.reason ?? null,
              extractedAt: new Date().toISOString(),
            },
          }
        : {}),
    };

    const autoDeadline = !dispute.deadlineAt && verdict.deadlineAt ? verdict.deadlineAt : null;
    await prisma.claimDispute.update({
      where: { id: dispute.id },
      data: {
        status: "open",
        insurerReason: dispute.insurerReason ?? result.reason ?? null,
        analysis: analysisPayload as object,
        analysisUpdatedAt: new Date(),
        ...(autoDeadline
          ? {
              deadlineAt: autoDeadline,
              deadlineVerificationStatus: "source_verified",
              deadlineSourcePage: verdict.sourcePage,
              deadlineSourceQuote: verdict.sourceQuote,
            }
          : {}),
      },
    });
    if (autoDeadline) {
      await proposeClaimAction({
        claimId: claim.id,
        title: `Appeal deadline: ${autoDeadline.toISOString().slice(0, 10)}`,
        description: "Appeal/representation deadline extracted from the rejection document and verified verbatim against the source page.",
        category: "deadline",
        dueAt: autoDeadline,
        requiresApproval: false,
        sourceType: "system",
        sourceId: `appeal-deadline:${dispute.id}`,
        dedupeKey: `appeal-deadline:${dispute.id}`,
        actorId: req.userId,
      });
      await prisma.claimEvent.create({
        data: {
          claimId: claim.id,
          type: "system",
          summary: `Appeal deadline detected: ${autoDeadline.toISOString().slice(0, 10)}`,
          data: { source: "ai_deadline_extraction", disputeId: dispute.id, verified: true, sourcePage: verdict.sourcePage },
        },
      });
    } else if (verdict.suggestedDeadlineAt) {
      // Unverified suggestion: record it for review, never as the deadline.
      await proposeClaimAction({
        claimId: claim.id,
        title: `Confirm appeal deadline: ${verdict.suggestedDeadlineAt.toISOString().slice(0, 10)}`,
        description: `A possible appeal deadline was extracted but could not be verified against the source document (${verdict.reason ?? "no quote"}). Confirm or correct it on the dispute.`,
        category: "deadline",
        dueAt: verdict.suggestedDeadlineAt,
        requiresApproval: true,
        sourceType: "system",
        sourceId: `appeal-deadline-suggest:${dispute.id}`,
        dedupeKey: `appeal-deadline-suggest:${dispute.id}`,
        actorId: req.userId,
      });
      await prisma.claimEvent.create({
        data: {
          claimId: claim.id,
          type: "system",
          summary: `Unverified appeal deadline suggestion: ${verdict.suggestedDeadlineAt.toISOString().slice(0, 10)}`,
          data: { source: "ai_deadline_extraction", disputeId: dispute.id, verified: false, reason: verdict.reason ?? null },
        },
      });
    }
    await prisma.claimEvent.create({
      data: { claimId: claim.id, type: "analysis", summary: "Dispute analysed", data: { source: "ai", disputeId: dispute.id } },
    });
    res.json({ ...result, deadlineExtraction: (analysisPayload as { deadlineExtraction?: unknown }).deadlineExtraction ?? null });
  } catch (err) {
    await prisma.claimDispute.update({ where: { id: dispute.id }, data: { status: "open" } });
    throw err;
  }
}, "Failed to analyze dispute"));

/**
 * The policyholder confirms (or corrects) an extracted appeal deadline. Only
 * an explicit owner action promotes a suggestion to the authoritative
 * deadlineAt — recorded as user_confirmed with an active reminder.
 */
router.post("/:disputeId/deadline/confirm", asyncHandler(async (req, res) => {
  const claim = res.locals.claim;
  const dispute = await ownedDispute(claim.id, req.params.disputeId);
  if (!dispute) { res.status(404).json({ error: "Dispute not found" }); return; }

  const raw = typeof req.body?.deadlineAt === "string" ? req.body.deadlineAt : null;
  const deadline = raw ? new Date(raw) : null;
  if (!deadline || Number.isNaN(deadline.getTime())) {
    res.status(400).json({ error: "deadlineAt must be a valid date" }); return;
  }

  const analysis = (dispute.analysis ?? {}) as Record<string, any>;
  const extraction = analysis.deadlineExtraction as { suggestedDeadlineAt?: string | null } | undefined;
  const suggested = extraction?.suggestedDeadlineAt ? new Date(extraction.suggestedDeadlineAt) : null;
  // The confirmed date must match the extracted suggestion (allowing the user
  // to supply it explicitly when the analysis JSON was cleared).
  if (suggested && Math.abs(suggested.getTime() - deadline.getTime()) > 86_400_000) {
    res.status(400).json({ error: "deadlineAt does not match the extracted suggestion" }); return;
  }

  await prisma.claimDispute.update({
    where: { id: dispute.id },
    data: {
      deadlineAt: deadline,
      deadlineVerificationStatus: "user_confirmed",
      deadlineConfirmedBy: req.userId!,
      deadlineConfirmedAt: new Date(),
    },
  });
  await proposeClaimAction({
    claimId: claim.id,
    title: `Appeal deadline: ${deadline.toISOString().slice(0, 10)}`,
    description: "Appeal/representation deadline confirmed by the policyholder.",
    category: "deadline",
    dueAt: deadline,
    requiresApproval: false,
    sourceType: "user",
    sourceId: `appeal-deadline-confirm:${dispute.id}`,
    dedupeKey: `appeal-deadline:${dispute.id}`,
    actorId: req.userId,
  });
  await prisma.claimEvent.create({
    data: {
      claimId: claim.id,
      type: "system",
      summary: `Appeal deadline confirmed by policyholder: ${deadline.toISOString().slice(0, 10)}`,
      data: { source: "user", disputeId: dispute.id },
    },
  });
  res.json({ deadlineAt: deadline, deadlineVerificationStatus: "user_confirmed" });
}, "Failed to confirm deadline"));

router.post("/:disputeId/confirm", asyncHandler(async (req, res) => {
  const dispute = await ownedDispute(res.locals.claim.id, req.params.disputeId);
  if (!dispute) { res.status(404).json({ error: "Dispute not found" }); return; }
  // Confirms the dispute record (status -> resolved is user-driven; here we just acknowledge analysis).
  await prisma.claimEvent.create({
    data: { claimId: res.locals.claim.id, type: "edit", summary: "Dispute details confirmed", data: { source: "user", disputeId: dispute.id } },
  });
  res.sendStatus(204);
}, "Failed to confirm dispute"));

/**
 * Mark a dispute resolved or withdrawn. The status change and the durable
 * claim.dispute_resolved workflow event commit in ONE transaction, so the
 * dispute-resolution step can never close without the workflow being notified.
 */
router.post("/:disputeId/resolve", asyncHandler(async (req, res) => {
  const claim = res.locals.claim;
  const dispute = await ownedDispute(claim.id, req.params.disputeId);
  if (!dispute) { res.status(404).json({ error: "Dispute not found" }); return; }
  const outcome = req.body?.outcome === "withdrawn" ? "withdrawn" : "resolved";
  if (dispute.status === "resolved" || dispute.status === "withdrawn") {
    res.status(409).json({ error: `Dispute already ${dispute.status}` }); return;
  }
  await prisma.$transaction(async (tx) => {
    await tx.claimDispute.update({ where: { id: dispute.id }, data: { status: outcome } });
    await tx.claimEvent.create({
      data: { claimId: claim.id, type: "edit", summary: `Dispute ${outcome}`, data: { source: "user", disputeId: dispute.id } },
    });
    await enqueueWorkflowEvent(tx, {
      claimId: claim.id,
      type: "claim.dispute_resolved",
      source: "user",
      idempotencyKey: `claim.dispute_resolved:${claim.id}:${dispute.id}`,
      payload: { disputeId: dispute.id, outcome },
    });
  });
  res.sendStatus(204);
}, "Failed to resolve dispute"));

router.get("/:disputeId/line-items", asyncHandler(async (req, res) => {
  const dispute = await ownedDispute(res.locals.claim.id, req.params.disputeId);
  if (!dispute) { res.status(404).json({ error: "Dispute not found" }); return; }
  const version = req.query.version != null ? Number(req.query.version) : null;
  if (version != null && Number.isFinite(version)) {
    res.json(await getSettlementVersion(dispute.id, version));
    return;
  }
  res.json(await prisma.settlementLineItem.findMany({
    where: { disputeId: dispute.id, isCurrent: true },
    orderBy: { createdAt: "asc" },
  }));
}, "Failed to load line items"));

router.get("/:disputeId/line-items/versions", asyncHandler(async (req, res) => {
  const dispute = await ownedDispute(res.locals.claim.id, req.params.disputeId);
  if (!dispute) { res.status(404).json({ error: "Dispute not found" }); return; }
  res.json(await listSettlementVersions(dispute.id));
}, "Failed to load settlement versions"));

router.post("/:disputeId/line-items", asyncHandler(async (req, res) => {
  const dispute = await ownedDispute(res.locals.claim.id, req.params.disputeId);
  if (!dispute) { res.status(404).json({ error: "Dispute not found" }); return; }
  const items = parseSettlementItems(req.body?.items ?? req.body);
  try {
    const computation = await saveSettlementLineItems(dispute.id, res.locals.claim.id, items);
    res.json(computation);
  } catch (err) {
    if (err instanceof DisputeValidationError) { res.status(404).json({ error: err.message }); return; }
    throw err;
  }
}, "Failed to save line items"));

router.post("/:disputeId/appeals", asyncHandler(async (req, res) => {
  const dispute = await ownedDispute(res.locals.claim.id, req.params.disputeId);
  if (!dispute) { res.status(404).json({ error: "Dispute not found" }); return; }
  const claim = res.locals.claim;
  const analysis = req.body?.analysis && typeof req.body.analysis === "object" ? req.body.analysis : {};
  const draft = await generateAppealDraft({
    claimId: claim.id,
    disputeId: dispute.id,
    analysis,
    claim: {
      claimNumber: claim.claimNumber, policyNumber: claim.policyNumber,
      claimAmount: claim.claimAmount, settlementAmount: claim.settlementAmount,
    },
  });
  res.status(201).json(draft);
}, "Failed to generate appeal"));

// Claim-level appeal drafts (no dispute) and dispute-scoped draft management.
router.get("/:disputeId/appeals", asyncHandler(async (req, res) => {
  const dispute = await ownedDispute(res.locals.claim.id, req.params.disputeId);
  if (!dispute) { res.status(404).json({ error: "Dispute not found" }); return; }
  res.json(await listAppealDrafts(res.locals.claim.id, dispute.id));
}, "Failed to load appeals"));

router.put("/:disputeId/appeals/:draftId", asyncHandler(async (req, res) => {
  const dispute = await ownedDispute(res.locals.claim.id, req.params.disputeId);
  if (!dispute) { res.status(404).json({ error: "Dispute not found" }); return; }
  const draft = await getAppealDraft(String(req.params.draftId), res.locals.claim.id);
  if (!draft || draft.disputeId !== dispute.id) { res.status(404).json({ error: "Draft not found" }); return; }
  if (typeof req.body?.content !== "string") { res.status(400).json({ error: "content is required" }); return; }
  const updated = await updateAppealDraft(draft.id, res.locals.claim.id, req.body.content);
  res.json(updated);
}, "Failed to update appeal"));

export default router;
