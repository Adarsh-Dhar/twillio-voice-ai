import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";
import contactsRouter from "./contacts";
import contactFilesRouter from "./contactFiles";
import callsRouter from "./calls";
import claimsRouter from "./claims";
import policiesRouter from "./policies";
import questionsRouter from "./questions";
import notificationsRouter from "./notifications";
import insurersRouter from "./insurers";
import twilioRouter from "./twilioWebhooks";
import externalSharesRouter from "./externalShares";
import integrationsRouter from "./integrations";
import adminBenchmarksRouter from "./adminBenchmarks";
import adminInsurersRouter from "./admin/insurers";
import adminReadinessTemplatesRouter from "./admin/readinessTemplates";
import adminWorkflowTemplatesRouter from "./admin/workflowTemplates";
import adminIntegrationMonitoringRouter from "./admin/integrationMonitoring";
import { requireAuth } from "../lib/authMiddleware";
import { requireIndividual } from "../lib/roles";
import { requirePlatformAdmin } from "../lib/platformAdmin";
import { asyncHandler } from "../lib/asyncHandler";

const router: IRouter = Router();

// ── Public routes ─────────────────────────────────────────────────────────
router.use(healthRouter);
router.use(authRouter);
router.use(twilioRouter);
// Public secure-share endpoints — gated by high-entropy tokens only.
router.use("/share", externalSharesRouter);

// ── Protected routes (require authentication) ─────────────────────────────
router.use(asyncHandler(requireAuth, "Authentication failed"));

// ── ClaimMate routes ──────────────────────────────────────────────────────
// All authenticated accounts are individual policyholders; contacts are
// locally owned insurer records and never require their own login.
router.use("/claims", requireIndividual, claimsRouter);
router.use("/policies", requireIndividual, policiesRouter);
router.use("/insurers", requireIndividual, insurersRouter);
// Global insurer integrations are platform configuration — admin-only.
// Policyholders see per-claim capabilities via /claims/:claimId/integrations.
router.use("/admin/integrations", requirePlatformAdmin, integrationsRouter);
router.use("/admin/benchmarks", requirePlatformAdmin, adminBenchmarksRouter);
router.use("/admin/insurers", requirePlatformAdmin, adminInsurersRouter);
router.use("/admin/readiness/templates", requirePlatformAdmin, adminReadinessTemplatesRouter);
router.use("/admin/workflows", requirePlatformAdmin, adminWorkflowTemplatesRouter);
router.use("/admin/integration-monitoring", requirePlatformAdmin, adminIntegrationMonitoringRouter);
router.use("/calls", requireIndividual, callsRouter);
// Questions stay mounted: the voice agent escalates live questions to the
// owner mid-call and LiveQuestionModal answers them through this router.
router.use("/questions", requireIndividual, questionsRouter);
router.use("/notifications", requireIndividual, notificationsRouter);
router.use("/contacts/:contactId/files", requireIndividual, contactFilesRouter); // before contactsRouter
router.use("", requireIndividual, contactsRouter);

export default router;
