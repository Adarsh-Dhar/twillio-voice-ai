import { Router, type IRouter } from "express";
import multer from "multer";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import { checkUpload, MAX_FILE_BYTES } from "../services/contactFiles";
import { READABLE_MIME } from "../services/claimmate";
import { processDocumentFile } from "../services/documents/documentAnalyzer";
import { indexPolicyDocument } from "../services/policies/clauseIndexer";
import { getCoverageSummary } from "../services/policies/coverageAnalyzer";
import { searchPolicyClauses } from "../services/policies/policyRetriever";
import {
  parsePolicyInput,
  verifyPolicyAccess,
  createPolicy,
  updatePolicy,
} from "../services/policies/policyService";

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

export default router;
