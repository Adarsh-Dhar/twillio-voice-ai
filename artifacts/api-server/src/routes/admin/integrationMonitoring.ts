import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../../lib/asyncHandler";

// Mounted at /admin/integration-monitoring — requirePlatformAdmin applied by
// parent router. Read-only operational visibility; mutations stay on the
// dedicated admin routers.
const router: IRouter = Router();

router.get("/events", asyncHandler(async (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : null;
  const integrationId = typeof req.query.integrationId === "string" ? req.query.integrationId : null;
  res.json(await prisma.integrationEvent.findMany({
    where: {
      ...(status ? { processingStatus: status } : {}),
      ...(integrationId ? { integrationId } : {}),
    },
    orderBy: { receivedAt: "desc" },
    take: 200,
    include: {
      integration: { select: { id: true, adapterKey: true, integrationType: true, status: true } },
      claim: { select: { id: true, claimNumber: true } },
    },
  }));
}, "Failed to list integration events"));

router.get("/workflow-events", asyncHandler(async (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : null;
  res.json(await prisma.workflowEventOutbox.findMany({
    where: status ? { status } : {},
    orderBy: { createdAt: "desc" },
    take: 200,
    include: { claim: { select: { id: true, claimNumber: true } } },
  }));
}, "Failed to list workflow events"));

router.get("/summary", asyncHandler(async (_req, res) => {
  const [integrations, eventStats, outboxStats, slaBreaches, deadEvents] = await Promise.all([
    prisma.insurerIntegration.findMany({
      select: { id: true, adapterKey: true, integrationType: true, status: true, environment: true, updatedAt: true },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.integrationEvent.groupBy({ by: ["processingStatus"], _count: true }),
    prisma.workflowEventOutbox.groupBy({ by: ["status"], _count: true }),
    prisma.sLAClock.count({ where: { status: "breached" } }),
    prisma.workflowEventOutbox.count({ where: { status: "dead" } }),
  ]);
  res.json({
    integrations,
    integrationEvents: Object.fromEntries(eventStats.map((s) => [s.processingStatus, s._count])),
    workflowEvents: Object.fromEntries(outboxStats.map((s) => [s.status, s._count])),
    slaBreaches,
    deadWorkflowEvents: deadEvents,
  });
}, "Failed to load monitoring summary"));

export default router;
