import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import { runValuation } from "../services/valuation/settlementValuator";
import { explainValuation } from "../services/valuation/valuationExplanation";
import { extractExpenseItems } from "../services/valuation/expenseExtractor";
import { findBenchmarks } from "../services/valuation/benchmarkRetriever";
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

// Benchmark datasets are global, administrator-governed data — import and
// approval live under /admin/benchmarks. Policyholders only read approved
// benchmarks via GET /benchmarks above.

export default router;
