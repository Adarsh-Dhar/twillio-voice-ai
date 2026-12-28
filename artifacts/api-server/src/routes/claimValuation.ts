import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import { runValuation } from "../services/valuation/settlementValuator";
import { explainValuation } from "../services/valuation/valuationExplanation";
import { extractExpenseItems } from "../services/valuation/expenseExtractor";
import { findBenchmarks, importBenchmarkDataset } from "../services/valuation/benchmarkRetriever";
import { recordClaimEvent } from "../services/events/claimEvents";

// Mounted at /claims/:claimId/valuation — res.locals.claim set by parent.
const router: IRouter = Router({ mergeParams: true });

router.get("/runs", asyncHandler(async (_req, res) => {
  res.json(await prisma.valuationRun.findMany({
    where: { claimId: res.locals.claim.id },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { id: true, disputeId: true, status: true, createdAt: true, result: true },
  }));
}, "Failed to load valuation runs"));

/** Run (or re-run) the deterministic valuation for a dispute. */
router.post("/run", asyncHandler(async (req, res) => {
  const disputeId = typeof req.body?.disputeId === "string" ? req.body.disputeId : null;
  if (disputeId) {
    const dispute = await prisma.claimDispute.findFirst({ where: { id: disputeId, claimId: res.locals.claim.id } });
    if (!dispute) { res.status(404).json({ error: "Dispute not found on this claim" }); return; }
  }
  const result = await runValuation({ claimId: res.locals.claim.id, disputeId });
  if (!result) { res.status(404).json({ error: "No dispute found — create a dispute with settlement line items first" }); return; }
  res.json(result);
}, "Failed to run valuation"));

/** Expense items extracted for this claim. */
router.get("/expenses", asyncHandler(async (_req, res) => {
  res.json(await prisma.medicalExpenseItem.findMany({
    where: { claimId: res.locals.claim.id },
    orderBy: { createdAt: "asc" },
  }));
}, "Failed to load expense items"));

/** Trigger expense extraction from bill documents. */
router.post("/extract-expenses", asyncHandler(async (req, res) => {
  const result = await extractExpenseItems({
    claimId: res.locals.claim.id,
    disputeId: typeof req.body?.disputeId === "string" ? req.body.disputeId : null,
  });
  await recordClaimEvent({
    claimId: res.locals.claim.id, type: "analysis",
    summary: `Expense extraction: ${result.created} items (${result.unverified} unverified)`,
    data: { source: "valuation", ...result },
  }).catch(() => {});
  res.json(result);
}, "Failed to extract expenses"));

/** AI explanation of the latest valuation — narration only, never the math. */
router.post("/explain", asyncHandler(async (req, res) => {
  const runId = typeof req.body?.runId === "string" ? req.body.runId : null;
  const run = runId
    ? await prisma.valuationRun.findFirst({ where: { id: runId, claimId: res.locals.claim.id } })
    : await prisma.valuationRun.findFirst({ where: { claimId: res.locals.claim.id }, orderBy: { createdAt: "desc" } });
  if (!run?.result) { res.status(404).json({ error: "No valuation run found" }); return; }
  const result = run.result as unknown as Parameters<typeof explainValuation>[0];
  const explanation = await explainValuation(result);
  res.json({ runId: run.id, explanation });
}, "Failed to explain valuation"));

/** Look up cost benchmarks for a procedure code. */
router.get("/benchmarks", asyncHandler(async (req, res) => {
  const procedureCode = typeof req.query.procedureCode === "string" ? req.query.procedureCode : "";
  if (!procedureCode) { res.status(400).json({ error: "procedureCode is required" }); return; }
  res.json(await findBenchmarks({
    procedureCode,
    jurisdiction: typeof req.query.jurisdiction === "string" ? req.query.jurisdiction : null,
    region: typeof req.query.region === "string" ? req.query.region : null,
  }));
}, "Failed to load benchmarks"));

/** Import a benchmark dataset (owner-scoped). Requires declared source + reliability. */
router.post("/benchmarks", asyncHandler(async (req, res) => {
  const source = typeof req.body?.source === "string" ? req.body.source.trim() : "";
  if (!source) { res.status(400).json({ error: "source is required — benchmarks must cite their origin" }); return; }
  const reliability = ["official", "licensed", "aggregator", "unverified"].includes(String(req.body?.sourceReliability))
    ? String(req.body.sourceReliability) as "official" | "licensed" | "aggregator" | "unverified"
    : "unverified";
  const observations = Array.isArray(req.body?.observations) ? req.body.observations : [];
  if (observations.length === 0) { res.status(400).json({ error: "observations array is required" }); return; }
  const dataset = await importBenchmarkDataset({
    jurisdiction: typeof req.body?.jurisdiction === "string" ? req.body.jurisdiction : null,
    region: typeof req.body?.region === "string" ? req.body.region : null,
    procedureCode: typeof req.body?.procedureCode === "string" ? req.body.procedureCode : null,
    providerCategory: typeof req.body?.providerCategory === "string" ? req.body.providerCategory : null,
    source,
    sourceReliability: reliability,
    effectiveDate: typeof req.body?.effectiveDate === "string" ? new Date(req.body.effectiveDate) : null,
    expiryDate: typeof req.body?.expiryDate === "string" ? new Date(req.body.expiryDate) : null,
    observations: observations.slice(0, 500).map((o: Record<string, unknown>) => ({
      procedureCode: String(o.procedureCode ?? ""),
      region: typeof o.region === "string" ? o.region : null,
      observedLow: String(o.observedLow ?? "0"),
      observedMedian: String(o.observedMedian ?? "0"),
      observedHigh: String(o.observedHigh ?? "0"),
      currency: typeof o.currency === "string" ? o.currency : "INR",
      sampleSize: typeof o.sampleSize === "number" ? o.sampleSize : null,
      observedAt: typeof o.observedAt === "string" ? new Date(o.observedAt) : null,
    })).filter((o: { procedureCode: string }) => o.procedureCode),
  });
  res.status(201).json(dataset);
}, "Failed to import benchmark dataset"));

export default router;
