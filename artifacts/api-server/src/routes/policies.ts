import { Router, type IRouter } from "express";
import multer from "multer";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import { checkUpload, MAX_FILE_BYTES } from "../services/contactFiles";
import { READABLE_MIME } from "../services/claimmate";
import { processDocumentFile } from "../services/documents/documentAnalyzer";
import { indexPolicyDocument } from "../services/policies/clauseIndexer";
import { logger } from "../lib/logger";
import { getCoverageSummary } from "../services/policies/coverageAnalyzer";
import { searchPolicyClauses } from "../services/policies/policyRetriever";
import {
  parsePolicyInput,
  verifyPolicyAccess,
  createPolicy,
  updatePolicy,
} from "../services/policies/policyService";
import {
  ensureCurrentVersion,
  createNewVersion,
  listVersions,
  recordPolicyVersionEvent,
} from "../services/policies/policyVersioning";
import { analyzePolicyVersion } from "../services/policies/policyKnowledgeService";
import { comparePolicyVersions } from "../services/policies/policyComparator";
import { assessClaimCoverage } from "../services/policies/policyApplicability";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const router: IRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1 } });

router.get("/", asyncHandler(async (req, res) => {
  const policies = await prisma.insurancePolicy.findMany({
    where: { ownerId: req.userId! },
    orderBy: { updatedAt: "desc" },
    include: {
      insurerContact: { select: { name: true, business: true } },
      _count: { select: { claims: true, documents: true, clauses: true } },
    },
  });
  res.json(policies);
}, "Failed to load policies"));

router.post("/", asyncHandler(async (req, res) => {
  const { data, error } = parsePolicyInput(req.body);
  if (error) { res.status(400).json({ error }); return; }
  const insurer = await prisma.account.findFirst({
    where: { id: data.insurerContactId, ownerId: req.userId!, isService: true },
    select: { id: true },
  });
  if (!insurer) { res.status(404).json({ error: "Insurer contact not found" }); return; }
  const policy = await createPolicy(req.userId!, data).catch((err: any) => {
    if (err?.code === "P2002") return null;
    throw err;
  });
  if (!policy) { res.status(409).json({ error: "A policy with this number already exists for this insurer" }); return; }
  res.status(201).json({ id: policy.id });
}, "Failed to create policy"));

router.use("/:policyId", asyncHandler(async (req, res, next) => {
  const policy = await verifyPolicyAccess(req.userId!, String(req.params.policyId));
  if (!policy) { res.status(404).json({ error: "Policy not found" }); return; }
  res.locals.policy = policy;
  next();
}, "Failed to load policy"));

router.get("/:policyId", asyncHandler(async (_req, res) => {
  const policy = res.locals.policy;
  res.json(await prisma.insurancePolicy.findUnique({
    where: { id: policy.id },
    include: {
      insurerContact: { select: { name: true, business: true, phone: true } },
      claims: { select: { id: true, claimNumber: true, status: true, claimAmount: true }, orderBy: { updatedAt: "desc" } },
      documents: { select: { id: true, filename: true, mimeType: true, documentType: true, processingStatus: true, pageCount: true, createdAt: true } },
      _count: { select: { clauses: true } },
    },
  }));
}, "Failed to load policy"));

router.patch("/:policyId", asyncHandler(async (req, res) => {
  const { data, error } = parsePolicyInput({ ...req.body, insurerContactId: res.locals.policy.insurerContactId });
  if (error) { res.status(400).json({ error }); return; }
  const { insurerContactId: _ignored, ...updates } = data;
  await updatePolicy(res.locals.policy.id, updates);
  res.sendStatus(204);
}, "Failed to update policy"));

router.post("/:policyId/documents", upload.single("file"), asyncHandler(async (req, res) => {
  const policy = res.locals.policy;
  const check = checkUpload(req.file);
  if (!check.ok) { res.status(check.status).json({ error: check.error }); return; }
  if (!READABLE_MIME.includes(check.mimeType) && check.mimeType !== DOCX) {
    res.status(400).json({ error: "Use PDF, Word (.docx), JPG, PNG, TXT or CSV" }); return;
  }
  const file = await prisma.contactFile.create({
    data: {
      ownerId: req.userId!,
      contactId: policy.insurerContactId,
      policyId: policy.id,
      filename: check.filename,
      mimeType: check.mimeType,
      size: req.file!.size,
      data: new Uint8Array(req.file!.buffer),
      processingStatus: "processing",
    },
  });
  // Extract page text and index deterministic policy fields; clause rows come from analysis.
  const processed = await processDocumentFile({
    id: file.id, filename: file.filename, mimeType: file.mimeType, data: new Uint8Array(file.data),
  });
  const indexed = await indexPolicyDocument(policy.id, file.id);

  // Track the document as a policy version and kick off structured analysis.
  const version = await ensureCurrentVersion(policy.id, file.id);
  await recordPolicyVersionEvent(policy.id, `Policy document uploaded (v${version.versionNumber})`, {
    source: "user", versionId: version.id, fileId: file.id,
  });
  setImmediate(() => {
    analyzePolicyVersion(version.id).catch((err) =>
      logger.warn({ err: (err as Error).message, versionId: version.id }, "policy analysis failed"),
    );
  });
  res.status(201).json({
    id: file.id,
    extraction: { status: processed.extraction.status, pages: processed.extraction.totalPages },
    fields: indexed.fields,
    clauses: indexed.clauses,
    clauseStats: { verified: indexed.verified, unverified: indexed.unverified },
  });
}, "Failed to upload policy document"));

router.get("/:policyId/clauses", asyncHandler(async (req, res) => {
  const policy = res.locals.policy;
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const clauses = q
    ? await searchPolicyClauses(policy.id, q)
    : await prisma.policyClause.findMany({ where: { policyId: policy.id }, orderBy: { createdAt: "desc" } });
  res.json(clauses);
}, "Failed to load clauses"));

router.get("/:policyId/coverage", asyncHandler(async (_req, res) => {
  const coverage = await getCoverageSummary(res.locals.policy.id);
  if (!coverage) { res.status(404).json({ error: "Policy not found" }); return; }
  res.json(coverage);
}, "Failed to load coverage"));

// ── Policy versions ────────────────────────────────────────────────────────

router.get("/:policyId/versions", asyncHandler(async (_req, res) => {
  res.json(await listVersions(res.locals.policy.id));
}, "Failed to load policy versions"));

/** Ensure a current version exists (used before first analysis). */
router.post("/:policyId/versions", asyncHandler(async (req, res) => {
  const policy = res.locals.policy;
  const asNew = req.body?.newVersion === true;
  const documentId = typeof req.body?.documentId === "string" ? req.body.documentId : null;
  if (documentId) {
    const file = await prisma.contactFile.findFirst({ where: { id: documentId, policyId: policy.id } });
    if (!file) { res.status(404).json({ error: "Document not found on this policy" }); return; }
  }
  const version = asNew
    ? await createNewVersion({
        policyId: policy.id,
        documentId,
        effectiveFrom: typeof req.body?.effectiveFrom === "string" ? new Date(req.body.effectiveFrom) : null,
        effectiveTo: typeof req.body?.effectiveTo === "string" ? new Date(req.body.effectiveTo) : null,
      })
    : await ensureCurrentVersion(policy.id, documentId);
  await recordPolicyVersionEvent(policy.id, `Policy version ${version.versionNumber} ${asNew ? "created" : "initialised"}`, {
    source: "user", versionId: version.id, versionNumber: version.versionNumber,
  });
  res.status(201).json(version);
}, "Failed to create policy version"));

/** Run the full analysis pipeline on a version: structure, rules, dependencies. */
router.post("/:policyId/versions/:versionId/analyze", asyncHandler(async (req, res) => {
  const policy = res.locals.policy;
  const version = await prisma.policyVersion.findFirst({
    where: { id: String(req.params.versionId), policyId: policy.id },
  });
  if (!version) { res.status(404).json({ error: "Policy version not found" }); return; }
  const result = await analyzePolicyVersion(version.id);
  res.json(result);
}, "Failed to analyze policy version"));

/** Compare two versions of this policy. */
router.get("/:policyId/versions/compare", asyncHandler(async (req, res) => {
  const policy = res.locals.policy;
  const a = typeof req.query.a === "string" ? req.query.a : "";
  const b = typeof req.query.b === "string" ? req.query.b : "";
  if (!a || !b) { res.status(400).json({ error: "Query params a and b (version ids) are required" }); return; }
  const [va, vb] = await Promise.all([
    prisma.policyVersion.findFirst({ where: { id: a, policyId: policy.id } }),
    prisma.policyVersion.findFirst({ where: { id: b, policyId: policy.id } }),
  ]);
  if (!va || !vb) { res.status(404).json({ error: "Version not found on this policy" }); return; }
  const comparison = await comparePolicyVersions(va.id, vb.id);
  res.json(comparison);
}, "Failed to compare policy versions"));

/** Deterministic coverage evaluation of a claim against this policy. */
router.post("/:policyId/coverage-evaluate", asyncHandler(async (req, res) => {
  const policy = res.locals.policy;
  const claimId = typeof req.body?.claimId === "string" ? req.body.claimId : "";
  if (!claimId) { res.status(400).json({ error: "claimId is required" }); return; }
  const claim = await prisma.claim.findFirst({ where: { id: claimId, ownerId: req.userId! } });
  if (!claim) { res.status(404).json({ error: "Claim not found" }); return; }
  if (claim.policyId && claim.policyId !== policy.id) {
    res.status(409).json({ error: "Claim is linked to a different policy" }); return;
  }
  const versionId = typeof req.body?.versionId === "string" ? req.body.versionId : null;
  if (versionId) {
    const v = await prisma.policyVersion.findFirst({ where: { id: versionId, policyId: policy.id } });
    if (!v) { res.status(404).json({ error: "Policy version not found" }); return; }
  }
  const result = await assessClaimCoverage({ claimId: claim.id, versionId: versionId ?? undefined, persist: true });
  if (!result) { res.status(404).json({ error: "No policy version available for evaluation" }); return; }
  res.json(result);
}, "Failed to evaluate coverage"));

/** List coverage rules for a version. */
router.get("/:policyId/versions/:versionId/rules", asyncHandler(async (req, res) => {
  const policy = res.locals.policy;
  const version = await prisma.policyVersion.findFirst({
    where: { id: String(req.params.versionId), policyId: policy.id },
  });
  if (!version) { res.status(404).json({ error: "Policy version not found" }); return; }
  res.json(await prisma.coverageRule.findMany({
    where: { policyVersionId: version.id },
    orderBy: { createdAt: "asc" },
    include: { clause: { select: { clauseNumber: true, title: true, pageNumber: true } } },
  }));
}, "Failed to load coverage rules"));

export default router;
