import { prisma } from "@workspace/db-prisma";

/** Workflow history: instances, steps and SLA clocks for a claim. */

export async function getWorkflowHistory(claimId: string) {
  const instances = await prisma.workflowInstance.findMany({
    where: { claimId },
    orderBy: { startedAt: "desc" },
    include: {
      definition: { select: { id: true, name: true, version: true, claimType: true } },
      steps: { orderBy: { id: "asc" } },
    },
  });
  const slas = await prisma.sLAClock.findMany({
    where: { claimId },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return { instances, slas };
}

export async function getWorkflowStatus(claimId: string) {
  const instance = await prisma.workflowInstance.findFirst({
    where: { claimId, status: "active" },
    orderBy: { startedAt: "desc" },
    include: {
      definition: { select: { name: true, claimType: true, steps: { orderBy: { sequence: "asc" } } } },
      steps: true,
    },
  });
  if (!instance) return null;
  const activeClocks = await prisma.sLAClock.findMany({
    where: { claimId, status: { in: ["running", "paused"] } },
    orderBy: { dueAt: "asc" },
  });
  return {
    instance: {
      id: instance.id,
      status: instance.status,
      currentStage: instance.currentStage,
      startedAt: instance.startedAt,
      definition: {
        name: instance.definition.name,
        claimType: instance.definition.claimType,
        steps: instance.definition.steps,
      },
    },
    steps: instance.steps.map((s) => ({
      stepCode: s.stepCode,
      status: s.status,
      startedAt: s.startedAt,
      completedAt: s.completedAt,
      blockingReason: s.blockingReason,
    })),
    activeSLAs: activeClocks,
  };
}
