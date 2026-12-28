import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import { importBenchmarkDataset } from "../services/valuation/benchmarkRetriever";
import { recordAdminAudit } from "../lib/adminAudit";

// Mounted at /admin/benchmarks — requirePlatformAdmin applied by parent router.
const router: IRouter = Router();

const RELIABILITY = ["official", "licensed", "aggregator", "unverified"] as const;

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string" || !value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isNonNegativeNumberString(v: unknown): boolean {
  if (typeof v !== "string" && typeof v !== "number") return false;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0;
}

router.get("/", asyncHandler(async (_req, res) => {
  res.json(await prisma.costBenchmarkDataset.findMany({
    orderBy: { updatedAt: "desc" },
    take: 200,
    include: { _count: { select: { observations: true } } },
  }));
}, "Failed to list benchmark datasets"));

/** Import a dataset. Always lands as pending_review/unverified. */
router.post("/", asyncHandler(async (req, res) => {
  const source = typeof req.body?.source === "string" ? req.body.source.trim() : "";
  if (!source) { res.status(400).json({ error: "source is required — benchmarks must cite their origin" }); return; }

  const effectiveDate = parseDate(req.body?.effectiveDate);
  const expiryDate = parseDate(req.body?.expiryDate);
  if ((req.body?.effectiveDate && !effectiveDate) || (req.body?.expiryDate && !expiryDate)) {
    res.status(400).json({ error: "effectiveDate/expiryDate must be valid dates" }); return;
  }
  if (effectiveDate && expiryDate && expiryDate <= effectiveDate) {
    res.status(400).json({ error: "expiryDate must be after effectiveDate" }); return;
  }

  const observations = Array.isArray(req.body?.observations) ? req.body.observations : [];
  if (observations.length === 0) { res.status(400).json({ error: "observations array is required" }); return; }

  const cleaned = observations.slice(0, 500).map((o: Record<string, unknown>) => ({
    procedureCode: String(o.procedureCode ?? "").trim(),
    region: typeof o.region === "string" ? o.region : null,
    observedLow: String(o.observedLow ?? ""),
    observedMedian: String(o.observedMedian ?? ""),
    observedHigh: String(o.observedHigh ?? ""),
    currency: typeof o.currency === "string" && o.currency ? o.currency : "INR",
    sampleSize: typeof o.sampleSize === "number" && Number.isFinite(o.sampleSize) && o.sampleSize >= 0 ? Math.floor(o.sampleSize) : null,
    observedAt: parseDate(o.observedAt),
  })).filter((o: { procedureCode: string }) => o.procedureCode);

  const invalid = cleaned.find((o: { observedLow: string; observedMedian: string; observedHigh: string }) =>
    !isNonNegativeNumberString(o.observedLow) ||
    !isNonNegativeNumberString(o.observedMedian) ||
    !isNonNegativeNumberString(o.observedHigh) ||
    Number(o.observedLow) > Number(o.observedMedian) ||
    Number(o.observedMedian) > Number(o.observedHigh));
  if (!cleaned.length || invalid) {
    res.status(400).json({ error: "each observation needs procedureCode and 0 <= low <= median <= high amounts" }); return;
  }

  const dataset = await importBenchmarkDataset({
    jurisdiction: typeof req.body?.jurisdiction === "string" ? req.body.jurisdiction : null,
    region: typeof req.body?.region === "string" ? req.body.region : null,
    procedureCode: typeof req.body?.procedureCode === "string" ? req.body.procedureCode : null,
    providerCategory: typeof req.body?.providerCategory === "string" ? req.body.providerCategory : null,
    source,
    sourceUrl: typeof req.body?.sourceUrl === "string" ? req.body.sourceUrl : null,
    license: typeof req.body?.license === "string" ? req.body.license : null,
    methodology: typeof req.body?.methodology === "string" ? req.body.methodology : null,
    submittedBy: req.userId ?? null,
    effectiveDate,
    expiryDate,
    observations: cleaned,
  });
  await recordAdminAudit({
    actorId: req.userId ?? "unknown", action: "benchmark.import",
    targetType: "CostBenchmarkDataset", targetId: dataset.id,
    detail: { source, observations: cleaned.length },
  }).catch(() => {});
  res.status(201).json(dataset);
}, "Failed to import benchmark dataset"));

/** Approve a pending dataset — the only path to authoritative reliability. */
router.post("/:id/approve", asyncHandler(async (req, res) => {
  const dataset = await prisma.costBenchmarkDataset.findUnique({ where: { id: String(req.params.id) } });
  if (!dataset) { res.status(404).json({ error: "Dataset not found" }); return; }
  if (dataset.approvalStatus === "retired") { res.status(409).json({ error: "Retired datasets cannot be approved" }); return; }

  const reliability = RELIABILITY.includes(String(req.body?.sourceReliability) as typeof RELIABILITY[number])
    ? String(req.body.sourceReliability)
    : dataset.sourceReliability === "unverified" ? "licensed" : dataset.sourceReliability;

  // "official" reliability requires an audited source review: the dataset must
  // carry a source URL, licence and methodology, and this approval is itself
  // recorded in the admin audit trail below.
  if (reliability === "official" && (!dataset.sourceUrl || !dataset.license || !dataset.methodology)) {
    res.status(400).json({ error: "Official reliability requires sourceUrl, license and methodology on the dataset" });
    return;
  }

  const updated = await prisma.costBenchmarkDataset.update({
    where: { id: dataset.id },
    data: {
      approvalStatus: "approved",
      sourceReliability: reliability,
      reviewedBy: req.userId ?? null,
      reviewedAt: new Date(),
      rejectionReason: null,
    },
  });
  await recordAdminAudit({
    actorId: req.userId ?? "unknown", action: "benchmark.approve",
    targetType: "CostBenchmarkDataset", targetId: dataset.id,
    detail: { sourceReliability: reliability },
  }).catch(() => {});
  res.json(updated);
}, "Failed to approve benchmark dataset"));

router.post("/:id/reject", asyncHandler(async (req, res) => {
  const reason = typeof req.body?.reason === "string" ? req.body.reason.slice(0, 2000) : null;
  const updated = await prisma.costBenchmarkDataset.updateMany({
    where: { id: String(req.params.id), approvalStatus: { not: "retired" } },
    data: {
      approvalStatus: "rejected",
      reviewedBy: req.userId ?? null,
      reviewedAt: new Date(),
      rejectionReason: reason,
    },
  });
  if (updated.count === 0) { res.status(404).json({ error: "Dataset not found or already retired" }); return; }
  await recordAdminAudit({
    actorId: req.userId ?? "unknown", action: "benchmark.reject",
    targetType: "CostBenchmarkDataset", targetId: String(req.params.id),
    detail: { reason },
  }).catch(() => {});
  res.json({ status: "rejected" });
}, "Failed to reject benchmark dataset"));

router.post("/:id/retire", asyncHandler(async (req, res) => {
  const updated = await prisma.costBenchmarkDataset.updateMany({
    where: { id: String(req.params.id), approvalStatus: { not: "retired" } },
    data: { approvalStatus: "retired", reviewedBy: req.userId ?? null, reviewedAt: new Date() },
  });
  if (updated.count === 0) { res.status(404).json({ error: "Dataset not found or already retired" }); return; }
  await recordAdminAudit({
    actorId: req.userId ?? "unknown", action: "benchmark.retire",
    targetType: "CostBenchmarkDataset", targetId: String(req.params.id),
  }).catch(() => {});
  res.json({ status: "retired" });
}, "Failed to retire benchmark dataset"));

export default router;
