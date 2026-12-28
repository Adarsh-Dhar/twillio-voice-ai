import { Router, type IRouter, type RequestHandler } from "express";
import { GoogleGenAI } from "@google/genai";
import { prisma, Prisma } from "@workspace/db-prisma";
import { logger } from "../lib/logger";
import { asyncHandler } from "../lib/asyncHandler";
import { dialContact, normalizePhone } from "../services/twilioCall";
import mammoth from "mammoth";
import multer from "multer";
import { checkUpload, MAX_FILE_BYTES, MAX_FILES_PER_CONTACT } from "../services/contactFiles";
import { recordCallStatus } from "../services/callStatus";
import { EDITABLE_FIELDS, STATUSES } from "../services/claimRecord";
import { LANGUAGES, verifySources, CLAIM_PROMPT, READABLE_MIME, parseClaimAnalysis } from "../services/claimmate";
import { processDocumentFile } from "../services/documents/documentAnalyzer";
import { persistExtractedFacts, type FilePages } from "../services/documents/factExtractor";
import { persistPolicyClauses } from "../services/documents/policyClauseExtractor";
import { generateEvidenceRequirements } from "../services/documents/evidenceGenerator";
import type { ExtractedPage } from "../services/documents/documentExtractor";
import claimActionsRouter from "./claimActions";
import claimPartiesRouter from "./claimParties";
import claimDisputesRouter from "./claimDisputes";
import claimCopilotRouter from "./claimCopilot";
import claimEvidenceRouter from "./claimEvidence";
import claimReadinessRouter from "./readiness";
import claimCoordinationRouter from "./claimCoordination";
import claimIntegrationsRouter from "./claimIntegrations";
import claimValuationRouter from "./claimValuation";
import claimWorkflowRouter from "./claimWorkflow";
import { resolveCallTarget } from "../services/parties/partyResolution";
import { extractProposedActions } from "../services/actions/actionExtractor";
import { proposeClaimAction } from "../services/actions/actionService";
import { scheduleReadinessReassessment } from "../services/readiness/readinessEngine";
import { enqueueWorkflowEvent } from "../services/workflows/workflowEventService";

// Mounted at /claims (individual accounts only). Every /:claimId route checks ownership.
const router: IRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1 } });
const MAX_TOTAL_BYTES = 14 * 1024 * 1024; // inline request limit, leaving room for base64

// Both actions cost money, so cap them per user (per server instance).
const hits = new Map<string, number[]>();
const limit = (name: string, max: number): RequestHandler => (req, res, next) => {
  const key = `${name}:${req.userId}`;
  const recent = (hits.get(key) ?? []).filter((t) => t > Date.now() - 10 * 60_000);
  if (recent.length >= max) { res.status(429).json({ error: "Too many requests. Try again in a few minutes." }); return; }
  hits.set(key, [...recent, Date.now()]);
  next();
};

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const owned = (userId: string, id: unknown) => prisma.claim.findFirst({ where: { id: String(id), ownerId: userId } });

const CLAIM_TYPES = ["cashless", "reimbursement"];

/** Returns the clean fields, or an error message for values outside the allowed lists. */
function details(body: any): { data: Partial<Record<(typeof EDITABLE_FIELDS)[number], string>>; error?: string } {
  const data: Partial<Record<(typeof EDITABLE_FIELDS)[number], string>> = {};
  for (const k of EDITABLE_FIELDS) {
    if (typeof body?.[k] === "string") data[k] = body[k].trim().slice(0, 600);
  }
  if (data.status !== undefined && !STATUSES.includes(data.status)) return { data, error: "Unknown status" };
  if (data.claimType && !CLAIM_TYPES.includes(data.claimType)) return { data, error: "Claim type must be cashless or reimbursement" };
  return { data };
}

router.get("/", asyncHandler(async (req, res) => {
  res.json(await prisma.claim.findMany({
    where: { ownerId: req.userId!, archivedAt: req.query.archived ? { not: null } : null }, orderBy: { updatedAt: "desc" }, omit: { analysis: true },
    include: { contact: { select: { name: true } } },
  }));
}, "Failed to load claims"));

router.post("/", asyncHandler(async (req, res) => {
  const contact = await prisma.account.findFirst({
    where: { id: String(req.body?.contactId), ownerId: req.userId!, isService: true },
    select: { id: true, name: true, business: true },
  });
  if (!contact) { res.status(404).json({ error: "Insurer contact not found" }); return; }
  const { data, error } = details(req.body);
  if (error) { res.status(400).json({ error }); return; }
  const claim = await prisma.$transaction(async (tx) => {
    const created = await tx.claim.create({
      data: {
        ...data,
        contactId: contact.id,
        ownerId: req.userId!,
        events: { create: { type: "created", summary: "Claim created" } },
        parties: {
          create: {
            role: "insurer",
            name: contact.business ?? contact.name ?? "Insurance company",
            organization: contact.business ?? null,
            contactId: contact.id,
            communicationAllowed: true,
          },
        },
      },
    });
    // Durable workflow event — committed atomically with the claim.
    await enqueueWorkflowEvent(tx, {
      claimId: created.id,
      type: "claim.created",
      source: "system",
      idempotencyKey: `claim.created:${created.id}`,
    });
    return created;
  });
  res.status(201).json({ id: claim.id });
}, "Failed to create claim"));

router.use("/:claimId", asyncHandler(async (req, res, next) => {
  const claim = await owned(req.userId!, req.params.claimId);
  if (!claim) { res.status(404).json({ error: "Claim not found" }); return; }
  res.locals.claim = claim;
  next();
}, "Failed to load claim"));

router.use("/:claimId/actions", claimActionsRouter);
router.use("/:claimId/parties", claimPartiesRouter);
router.use("/:claimId/disputes", claimDisputesRouter);
router.use("/:claimId/copilot", claimCopilotRouter);
router.use("/:claimId/evidence", claimEvidenceRouter);
router.use("/:claimId/readiness", claimReadinessRouter);
router.use("/:claimId/coordination", claimCoordinationRouter);
router.use("/:claimId/integrations", claimIntegrationsRouter);
router.use("/:claimId/valuation", claimValuationRouter);
router.use("/:claimId/workflow", claimWorkflowRouter);

router.get("/:claimId", asyncHandler(async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(await prisma.claim.findUnique({
    where: { id: res.locals.claim.id },
    include: {
      contact: { select: { name: true } },
      events: { orderBy: { createdAt: "desc" }, take: 50 },
      files: { select: { id: true, filename: true, documentType: true, processingStatus: true, pageCount: true }, orderBy: { createdAt: "desc" } },
      policy: { select: { id: true, policyNumber: true, policyType: true, status: true, effectiveFrom: true, effectiveTo: true, sumInsured: true, currency: true, insurerContact: { select: { name: true, business: true } }, clauses: { orderBy: { createdAt: "desc" }, take: 50, select: { id: true, clauseNumber: true, title: true, clauseText: true, pageNumber: true } } } },
      parties: { orderBy: [{ role: "asc" }, { createdAt: "asc" }] },
      actions: { orderBy: [{ status: "asc" }, { dueAt: "asc" }], include: { responsibleParty: { select: { id: true, role: true, name: true } } } },
      evidenceRequirements: { orderBy: { createdAt: "asc" } },
      extractedFacts: { orderBy: { createdAt: "desc" }, take: 100 },
      disputes: { orderBy: { createdAt: "desc" }, include: { _count: { select: { lineItems: true, appeals: true } } } },
      calls: {
        orderBy: { createdAt: "desc" }, take: 5,
        select: { id: true, status: true, createdAt: true, providerSid: true, messages: { orderBy: { createdAt: "asc" }, select: { id: true, role: true, content: true } } },
      },
    },
  }));
}, "Failed to load claim"));

router.patch("/:claimId", asyncHandler(async (req, res) => {
  const claim = res.locals.claim;
  const { data, error } = details(req.body);
  if (error) { res.status(400).json({ error }); return; }
  const changes = Object.entries(data).flatMap(([field, to]) =>
    (claim[field] ?? "") === to ? [] : [{ field, from: claim[field] ?? "", to }]);
  if (changes.length) {
    const statusChange = changes.find((c) => c.field === "status");
    const settlementChange = changes.find((c) => c.field === "settlementAmount");
    await prisma.$transaction(async (tx) => {
      await tx.claim.update({
        where: { id: claim.id },
        data: { ...data, events: { create: { type: "edit", summary: `You edited ${changes.map((c) => c.field).join(", ")}`, data: { source: "user", changes } } } },
      });
      // Mirror consequential manual edits into the durable workflow pipeline.
      if (statusChange?.to === "submitted") {
        await enqueueWorkflowEvent(tx, {
          claimId: claim.id, type: "claim.submitted", source: "user",
          idempotencyKey: `claim.submitted:${claim.id}:${Date.now()}`,
          payload: { via: "claim_edit" },
        });
      } else if (statusChange?.to === "closed") {
        await enqueueWorkflowEvent(tx, {
          claimId: claim.id, type: "claim.closed", source: "user",
          idempotencyKey: `claim.closed:${claim.id}:${Date.now()}`,
        });
      }
      if (settlementChange?.to && ["approved", "partially_approved", "paid", "closed"].includes(String(data.status ?? claim.status))) {
        await enqueueWorkflowEvent(tx, {
          claimId: claim.id, type: "settlement.received", source: "user",
          idempotencyKey: `settlement.received:${claim.id}:${Date.now()}`,
          payload: { settlementAmount: settlementChange.to, via: "claim_edit" },
        });
      }
    });
    // Claim facts changed (type, amount, dates) — re-run readiness checks.
    if (changes.some((c) => ["claimType", "claimAmount", "status", "policyNumber"].includes(c.field))) {
      scheduleReadinessReassessment(claim.id, "claim.updated");
    }
  }
  res.sendStatus(204);
}, "Failed to save claim"));

/** Roles whose calls may produce insurer-side workflow events. */
const INSURER_ROLES = new Set(["insurer", "tpa"]);
const CLINICAL_ROLES = new Set(["hospital", "doctor"]);

/**
 * Verified discharge/summary evidence on the claim. A weakly linked
 * "verified" record is NOT enough — the evidence must point at a source
 * file whose processing actually completed, and facts must carry a source
 * page and quotation, matching the readiness evaluator's standard.
 */
export async function hasVerifiedDischargeEvidence(
  tx: Prisma.TransactionClient,
  claimId: string,
): Promise<boolean> {
  const req = await tx.claimEvidenceRequirement.findFirst({
    where: {
      claimId,
      status: "verified",
      sourceFileId: { not: null },
      sourceFile: { processingStatus: "completed" },
      OR: [
        { code: { contains: "discharge", mode: "insensitive" } },
        { title: { contains: "discharge", mode: "insensitive" } },
        { code: { contains: "summary", mode: "insensitive" } },
        { title: { contains: "summary", mode: "insensitive" } },
        { code: { contains: "medical_record", mode: "insensitive" } },
        { title: { contains: "medical_record", mode: "insensitive" } },
      ],
    },
    select: { id: true },
  });
  if (req) return true;
  const facts = await tx.extractedFact.findMany({
    where: {
      claimId,
      verificationStatus: "verified",
      file: { processingStatus: "completed" },
      OR: [
        { factKey: { contains: "discharge", mode: "insensitive" } },
        { factKey: { contains: "summary", mode: "insensitive" } },
        { factKey: { contains: "medical_record", mode: "insensitive" } },
      ],
    },
    select: { sourcePage: true, sourceQuote: true },
    take: 20,
  });
  return facts.some(
    (f) => f.sourcePage != null && f.sourcePage > 0 && !!f.sourceQuote?.trim(),
  );
}

/**
 * The policyholder confirms (and may correct) what was extracted from a call.
 * Confirmed insurer/TPA/clinical milestones are enqueued as durable workflow
 * events in the SAME transaction — AI proposals alone never advance workflows.
 */
router.post("/:claimId/events/:eventId/confirm", asyncHandler(async (req, res) => {
  const claim = res.locals.claim;
  const event = await prisma.claimEvent.findFirst({ where: { id: String(req.params.eventId), claimId: claim.id, type: "update" } });
  if (!event) { res.status(404).json({ error: "Update not found" }); return; }
  const { data, error } = details(req.body);
  if (error) { res.status(400).json({ error }); return; }
  // Explicit milestone confirmations — booleans only, never event types.
  const confirmPreAuthorization = req.body?.confirmPreAuthorization === true;
  const confirmTreatmentCompleted = req.body?.confirmTreatmentCompleted === true;

  await prisma.$transaction(async (tx) => {
    await tx.claim.update({ where: { id: claim.id }, data });
    // The extracted values stay as they were; what the user confirmed is stored beside them.
    const milestones = (event.data as Record<string, unknown> | null)?.cashlessMilestones as
      | { preAuthorization?: { status?: string | null; reference?: string | null } | null;
          treatmentCompleted?: { value?: boolean | null } | null }
      | null
      | undefined;
    const confirmedMilestones: Record<string, unknown> = {};
    if (confirmPreAuthorization && milestones?.preAuthorization) {
      confirmedMilestones.preAuthorization = milestones.preAuthorization;
    }
    if (confirmTreatmentCompleted && milestones?.treatmentCompleted) {
      confirmedMilestones.treatmentCompleted = milestones.treatmentCompleted;
    }
    await tx.claimEvent.update({
      where: { id: event.id },
      data: {
        data: {
          ...(event.data as Record<string, unknown>),
          confirmed: data,
          confirmedMilestones,
        } as Prisma.InputJsonValue,
      },
    });

    // Resolve the call this update came from and its destination party.
    const call = event.callId
      ? await tx.call.findUnique({
          where: { id: event.callId },
          select: { id: true, claimId: true, claimPartyId: true, claimParty: { select: { role: true } } },
        })
      : null;
    if (!call || call.claimId !== claim.id) return;
    const partyRole = call.claimParty?.role ?? null;
    const insurerParty = partyRole !== null && INSURER_ROLES.has(partyRole);
    const clinicalParty = partyRole !== null && CLINICAL_ROLES.has(partyRole);

    const emit = (type: string, payload: Record<string, unknown>) =>
      enqueueWorkflowEvent(tx, {
        claimId: claim.id,
        type,
        source: "user",
        idempotencyKey: `call-confirmation:${event.id}:${type}`,
        payload: { ...payload, via: "call_confirmation" },
      });

    const confirmedStatus = typeof data.status === "string" ? data.status : null;
    const settlement = typeof data.settlementAmount === "string" ? data.settlementAmount.trim() : "";

    if (insurerParty) {
      if (confirmedStatus === "under_review") {
        await emit("insurer.acknowledged", { status: "under_review" });
      } else if (confirmedStatus === "approved" || confirmedStatus === "partially_approved" || confirmedStatus === "rejected") {
        await emit("insurer.decision", { decision: confirmedStatus });
      }
      if (settlement) {
        // A settlement figure is an offer/detail — payment is only claimed
        // when the policyholder explicitly confirms actual payment (paid).
        await emit("settlement.received", {
          settlementAmount: settlement,
          paymentConfirmed: confirmedStatus === "paid",
        });
      }
      // Pre-authorization requires a cashless claim, an insurer/TPA call and
      // a proposal actually extracted from that call's transcript. Only an
      // approved result may advance the workflow — pending/rejected outcomes
      // are recorded but must never be treated as approval to proceed.
      if (
        claim.claimType === "cashless" &&
        confirmPreAuthorization &&
        milestones?.preAuthorization?.status
      ) {
        const status = milestones.preAuthorization.status;
        if (status === "approved") {
          await emit("preauth.received", {
            status,
            reference: milestones.preAuthorization.reference ?? null,
          });
        } else {
          await tx.claimEvent.create({
            data: {
              claimId: claim.id,
              type: "edit",
              summary: `Pre-authorization ${status}`,
              data: { source: "user", status, via: "call_confirmation" },
            },
          });
          await tx.claimAction.upsert({
            where: { dedupeKey: `preauth-followup:${claim.id}:${event.id}` },
            create: {
              claimId: claim.id,
              category: "follow_up",
              title: `Follow up on pre-authorization (${status})`,
              description:
                status === "rejected"
                  ? "The insurer/TPA rejected pre-authorization. Do not proceed with treatment under this approval — contact the insurer/TPA for the reason and next steps."
                  : "Pre-authorization is still pending. Follow up with the insurer/TPA and record the outcome.",
              status: "active",
              requiresApproval: false,
              sourceEventId: event.id,
              dedupeKey: `preauth-followup:${claim.id}:${event.id}`,
            },
            update: {},
          });
        }
      }
    }

    // Treatment completion needs explicit confirmation plus a hospital/doctor
    // call or independently verified discharge evidence.
    if (
      confirmTreatmentCompleted &&
      milestones?.treatmentCompleted?.value === true &&
      (clinicalParty || (await hasVerifiedDischargeEvidence(tx, claim.id)))
    ) {
      await emit("treatment.completed", {});
    }
  });
  res.sendStatus(204);
}, "Failed to confirm update"));

router.post("/:claimId/archive", asyncHandler(async (req, res) => {
  const archived = req.body?.archived !== false;
  await prisma.claim.update({
    where: { id: res.locals.claim.id },
    data: { archivedAt: archived ? new Date() : null, events: { create: { type: "edit", summary: archived ? "Claim archived" : "Claim restored", data: { source: "user" } } } },
  });
  res.sendStatus(204);
}, "Failed to archive claim"));

/** Permanent removal is a second, deliberate step after archiving. */
router.delete("/:claimId", asyncHandler(async (_req, res) => {
  const claim = res.locals.claim;
  if (!claim.archivedAt) { res.status(409).json({ error: "Archive the claim before deleting it" }); return; }
  await prisma.$transaction([
    prisma.contactFile.deleteMany({ where: { claimId: claim.id } }),
    prisma.claim.delete({ where: { id: claim.id } }),
  ]);
  res.sendStatus(204);
}, "Failed to delete claim"));

router.get("/:claimId/documents/:fileId", asyncHandler(async (req, res) => {
  const claim = res.locals.claim;
  const file = await prisma.contactFile.findFirst({
    where: {
      id: String(req.params.fileId),
      ownerId: req.userId!,
      OR: [{ claimId: claim.id }, ...(claim.policyId ? [{ policyId: claim.policyId }] : [])],
    },
  });
  if (!file) { res.status(404).json({ error: "File not found" }); return; }
  res.set({ "Content-Type": file.mimeType, "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" });
  res.end(Buffer.from(file.data));
}, "Failed to download file"));

router.post("/:claimId/documents", upload.single("file"), asyncHandler(async (req, res) => {
  const claim = res.locals.claim;
  const check = checkUpload(req.file);
  if (!check.ok) { res.status(check.status).json({ error: check.error }); return; }
  if (!READABLE_MIME.includes(check.mimeType) && check.mimeType !== DOCX) {
    res.status(400).json({ error: "Use PDF, Word (.docx), JPG, PNG, TXT or CSV" }); return;
  }
  if ((await prisma.contactFile.count({ where: { contactId: claim.contactId, ownerId: req.userId! } })) >= MAX_FILES_PER_CONTACT) {
    res.status(400).json({ error: `File limit reached (${MAX_FILES_PER_CONTACT} per insurer)` }); return;
  }
  await prisma.contactFile.create({
    data: { ownerId: req.userId!, contactId: claim.contactId, claimId: claim.id, filename: check.filename, mimeType: check.mimeType, size: req.file!.size, data: new Uint8Array(req.file!.buffer) },
  });
  scheduleReadinessReassessment(claim.id, "document.uploaded");
  res.sendStatus(201);
}, "Failed to upload file"));

router.delete("/:claimId/documents/:fileId", asyncHandler(async (req, res) => {
  const file = await prisma.contactFile.findFirst({ where: { id: String(req.params.fileId), claimId: res.locals.claim.id }, select: { id: true, filename: true } });
  if (!file) { res.status(404).json({ error: "File not found" }); return; }
  await prisma.$transaction([
    prisma.contactFile.delete({ where: { id: file.id } }),
    prisma.claimEvent.create({ data: { claimId: res.locals.claim.id, type: "edit", summary: `You deleted ${file.filename}`, data: { source: "user" } } }),
  ]);
  res.sendStatus(204);
}, "Failed to delete file"));

router.post("/:claimId/analyze", limit("analyze", 10), asyncHandler(async (req, res) => {
  const claim = res.locals.claim;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) { res.status(503).json({ error: "GEMINI_API_KEY is not set" }); return; }

  const files = await prisma.contactFile.findMany({
    where: { ownerId: req.userId!, claimId: claim.id },
    orderBy: { createdAt: "desc" },
  });
  let total = 0;
  const used: typeof files = [];
  const skipped: string[] = [];
  for (const f of files) {
    if ((READABLE_MIME.includes(f.mimeType) || f.mimeType === DOCX) && total + f.size <= MAX_TOTAL_BYTES) {
      used.push(f);
      total += f.size;
    } else skipped.push(f.filename);
  }
  if (used.length === 0) { res.status(400).json({ error: "Upload a PDF, Word (.docx), image, TXT or CSV first" }); return; }

  // Stage 1: extract page-level text and persist DocumentPage rows + file metadata.
  const processed: { fileId: string; filename: string; pages: ExtractedPage[] }[] = [];
  const extractionFailures: string[] = [];
  for (const f of used) {
    try {
      const p = await processDocumentFile({ id: f.id, filename: f.filename, mimeType: f.mimeType, data: new Uint8Array(f.data) });
      processed.push({
        fileId: f.id,
        filename: f.filename,
        pages: p.extraction.pages.map((pg) => ({
          pageNumber: pg.pageNumber,
          text: pg.text,
          method: pg.method,
          confidence: pg.confidence,
        })),
      });
      if (p.extraction.status === "failed") extractionFailures.push(f.filename);
    } catch (err) {
      extractionFailures.push(f.filename);
      logger.error({ err, fileId: f.id }, "document extraction failed");
      await prisma.contactFile.update({ where: { id: f.id }, data: { processingStatus: "failed" } }).catch(() => {});
    }
  }
  const filePages: FilePages[] = processed.map((p) => ({ fileId: p.fileId, filename: p.filename, pages: p.pages }));

  const result = await new GoogleGenAI({ apiKey }).models.generateContent({
    model: process.env.GEMINI_ANALYSIS_MODEL ?? "gemini-flash-latest",
    contents: [{
      role: "user",
      parts: (await Promise.all(used.map(async (f) => [
        { text: `File: ${f.filename}` },
        f.mimeType === DOCX
          ? { text: (await mammoth.extractRawText({ buffer: Buffer.from(f.data) })).value }
          : { inlineData: { mimeType: f.mimeType, data: Buffer.from(f.data).toString("base64") } },
      ]))).flat(),
    }],
    config: { systemInstruction: CLAIM_PROMPT, responseMimeType: "application/json", temperature: 0.1 },
  });
  const sources = await Promise.all(used.map(async (f) => ({
    name: f.filename,
    mimeType: f.mimeType,
    text: f.mimeType === DOCX ? (await mammoth.extractRawText({ buffer: Buffer.from(f.data) })).value
      : f.mimeType.startsWith("text/") ? Buffer.from(f.data).toString("utf8") : null,
  })));
  const fresh = verifySources(parseClaimAnalysis(result.text ?? ""), result.text ?? "", sources);
  // A user-edited appeal draft is never overwritten by re-analysis; the new AI draft is kept
  // alongside it so the user can still compare or revert.
  const prev = (claim.analysis ?? {}) as Record<string, any>;
  const analysis = {
    ...fresh,
    skipped,
    extractionFailures,
    appealDraftAi: fresh.appealDraft ?? null,
    appealDraft: prev.appealDraftEdited ? prev.appealDraft ?? null : fresh.appealDraft ?? null,
    appealDraftEdited: prev.appealDraftEdited === true,
  };

  // Link the claim to a reusable InsurancePolicy when a policy number is known.
  let policyId = claim.policyId;
  const policyNumber = typeof claim.policyNumber === "string" ? claim.policyNumber.trim() : "";
  if (!policyId && policyNumber) {
    const policy = await prisma.insurancePolicy.findFirst({
      where: { ownerId: req.userId!, insurerContactId: claim.contactId, policyNumber },
    }) ?? await prisma.insurancePolicy.create({
      data: {
        ownerId: req.userId!,
        insurerContactId: claim.contactId,
        policyNumber,
        policyholderName: claim.policyholder ?? null,
        status: "active",
      },
    }).catch(() => null);
    if (policy) {
      policyId = policy.id;
      await prisma.claim.update({ where: { id: claim.id }, data: { policyId } });
    }
  }

  // Persist structured intelligence: verified facts, policy clauses, evidence checklist.
  // AI candidates stay unverified unless their quote matches extracted page text exactly.
  // Facts/clauses/requirements upsert by stable keys — re-analysis never deletes
  // verified facts, reviewed clauses, or requirements the user has acted on.
  const factsResult = await persistExtractedFacts({ claimId: claim.id, analysis: fresh, files: filePages });
  const clausesResult = await persistPolicyClauses({ claimId: claim.id, policyId, analysis: fresh, files: filePages });
  const evidenceCreated = await generateEvidenceRequirements({ claimId: claim.id, missingDocuments: fresh.missingDocuments });

  // Propose resolution actions from the analysis; AI proposals require approval and dedupe on re-runs.
  let actionsProposed = 0;
  for (const proposal of extractProposedActions(fresh)) {
    const { created } = await proposeClaimAction({ ...proposal, claimId: claim.id, sourceType: "document" });
    if (created) actionsProposed++;
  }

  await prisma.claim.update({
    where: { id: claim.id },
    data: {
      analysis: analysis as object,
      claimAmount: claim.claimAmount ?? analysis.claimedAmount,
      events: { create: { type: "analysis", summary: "Documents analysed", data: {
        source: "document analysis",
        files: used.map((f) => f.filename),
        facts: factsResult, clauses: clausesResult, evidenceCreated, actionsProposed, extractionFailures,
      } } },
    },
  });
  res.json({ analysis, skipped, extractionFailures, facts: factsResult, clauses: clausesResult, evidenceCreated, actionsProposed });
  // New facts/evidence arrived — re-assess readiness in the background.
  scheduleReadinessReassessment(claim.id, "analysis.completed");
}, "Failed to analyze claim"));

/** Save the policyholder's edits to the appeal draft, or revert to the AI draft. */
router.put("/:claimId/appeal", asyncHandler(async (req, res) => {
  const claim = res.locals.claim;
  const prev = (claim.analysis ?? {}) as Record<string, any>;
  let appealDraft: string | null;
  let appealDraftEdited: boolean;
  if (req.body?.revert === true) {
    appealDraft = typeof prev.appealDraftAi === "string" ? prev.appealDraftAi : null;
    appealDraftEdited = false;
  } else {
    if (typeof req.body?.text !== "string") { res.status(400).json({ error: "text is required" }); return; }
    appealDraft = req.body.text.slice(0, 20000);
    appealDraftEdited = appealDraft !== (prev.appealDraftAi ?? null);
  }
  await prisma.claim.update({
    where: { id: claim.id },
    data: {
      analysis: { ...prev, appealDraft, appealDraftEdited, appealDraftAi: prev.appealDraftAi ?? null } as object,
      events: { create: { type: "edit", summary: appealDraftEdited ? "You edited the appeal draft" : "Appeal draft restored to the AI version", data: { source: "user" } } },
    },
  });
  res.sendStatus(204);
}, "Failed to save appeal draft"));

router.post("/:claimId/calls", limit("call", 5), asyncHandler(async (req, res) => {
  const claim = res.locals.claim;
  const ivr = String(req.body?.ivr ?? "").trim();
  if (!/^[0-9*#w]{0,64}$/.test(ivr)) { res.status(400).json({ error: "Menu keys may use 0-9, *, # and w (half-second pause)" }); return; }
  const language = Object.hasOwn(LANGUAGES, req.body?.language) ? String(req.body.language) : undefined;
  if (claim.archivedAt) { res.status(409).json({ error: "Restore the claim first" }); return; }

  // Optional claim party: the destination ALWAYS comes from the resolved party
  // record — a phone number in the request body cannot override an authorized party.
  let to: string | null = null;
  let contactId = claim.contactId;
  let claimPartyId: string | undefined;
  if (req.body?.claimPartyId) {
    const resolved = await resolveCallTarget(claim.id, req.userId!, String(req.body.claimPartyId));
    if (resolved.error) { res.status(resolved.status ?? 400).json({ error: resolved.error }); return; }
    claimPartyId = resolved.target!.partyId;
    contactId = resolved.target!.contactId;
    to = resolved.target!.phone;
  } else {
    to = normalizePhone(req.body?.phone);
  }
  if (!to) { res.status(400).json({ error: "Enter the number as +countrycode, e.g. +14155550123" }); return; }
  try {
    const sid = await dialContact(req.userId!, contactId, to, claim.id, { ivr, language, partyId: claimPartyId });
    await recordCallStatus(claim.id, sid, "queued").catch((err) => logger.error({ err, sid }, "call placed but not recorded"));
    res.json({ sid });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : "Call failed" });
  }
}, "Failed to place call"));

export default router;
