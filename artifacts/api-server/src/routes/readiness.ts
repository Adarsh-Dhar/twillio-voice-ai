import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import {
  runReadinessAssessment,
  getLatestAssessment,
  listAssessments,
} from "../services/readiness/readinessEngine";
import { recordClaimEvent } from "../services/events/claimEvents";

// Mounted at /claims/:claimId/readiness — res.locals.claim set by parent router.
const router: IRouter = Router({ mergeParams: true });

router.get("/", asyncHandler(async (_req, res) => {
  const latest = await getLatestAssessment(res.locals.claim.id);
  if (!latest) { res.json({ assessment: null }); return; }
  res.json({ assessment: latest });
}, "Failed to load readiness assessment"));

router.get("/history", asyncHandler(async (_req, res) => {
  res.json(await listAssessments(res.locals.claim.id));
}, "Failed to load readiness history"));

/** Run a fresh assessment now. Versioned — previous assessments are kept. */
router.post("/run", asyncHandler(async (req, res) => {
  const result = await runReadinessAssessment({
    claimId: res.locals.claim.id,
    triggerEvent: "manual",
  });
  if (!result) { res.status(404).json({ error: "Claim not found" }); return; }
  res.status(201).json(result);
}, "Failed to run readiness assessment"));

/** Manage DB-backed readiness templates (owner-scoped admin surface). */
router.get("/templates", asyncHandler(async (_req, res) => {
  res.json(await prisma.readinessTemplate.findMany({
    where: { status: "active" },
    orderBy: [{ claimType: "asc" }, { version: "desc" }],
    select: {
      id: true, claimType: true, jurisdiction: true, policyProduct: true,
      version: true, effectiveFrom: true, effectiveTo: true, status: true,
      requirements: true,
    },
  }));
}, "Failed to load readiness templates"));

export default router;
