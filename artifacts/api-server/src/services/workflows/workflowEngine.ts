import { prisma } from "@workspace/db-prisma";
import { canTransition } from "./workflowTransitions";
import { selectWorkflowDefinition } from "./workflowRegistry";
import { evaluateStepConditions } from "./workflowEvaluator";
import { startSLA, completeSLAsForStep } from "./slaManager";
import { recordClaimEvent } from "../events/claimEvents";

/**
 * Workflow engine: deterministic, event-driven step advancement.
 * Instance steps carry only stepCode/status; names, triggers, conditions and
 * ordering come from the WorkflowStep definition rows.
 */

export interface WorkflowEvent {
  claimId: string;
  /** e.g. "readiness.completed", "claim.submitted", "insurer.decision" */
  type: string;
  /** Who/what produced the event — controls whether status transitions are allowed. */
  source?: "user" | "verified" | "system" | "integration";
  data?: Record<string, unknown>;
}

interface InstanceWithSteps {
  id: string;
  claimId: string;
  workflowDefinitionId: string;
  currentStage: string | null;
  status: string;
  steps: { id: string; stepCode: string; status: string }[];
}

/** Ordered definition steps for an instance. */
async function definitionSteps(instance: InstanceWithSteps) {
  return prisma.workflowStep.findMany({
    where: { workflowDefinitionId: instance.workflowDefinitionId },
    orderBy: { sequence: "asc" },
  });
}

/** Ensure an active workflow instance exists for the claim. */
export async function ensureWorkflowInstance(claimId: string) {
  const existing = await prisma.workflowInstance.findFirst({
    where: { claimId, status: "active" },
    include: { steps: true },
  });
  if (existing) return existing;

  const claim = await prisma.claim.findUnique({ where: { id: claimId } });
  if (!claim) return null;

  const policy = claim.policyId
    ? await prisma.insurancePolicy.findUnique({ where: { id: claim.policyId }, select: { insurerDirectoryId: true } })
    : null;
  const definition = await selectWorkflowDefinition(claim.claimType, policy?.insurerDirectoryId);
  if (!definition) return null;

  const instance = await prisma.workflowInstance.create({
    data: {
      claimId,
      workflowDefinitionId: definition.id,
      currentStage: definition.steps[0]?.stepCode ?? null,
      status: "active",
    },
  });
  for (const step of definition.steps) {
    await prisma.workflowInstanceStep.create({
      data: {
        instanceId: instance.id,
        stepCode: step.stepCode,
        status: step.sequence === 1 ? "active" : "pending",
        startedAt: step.sequence === 1 ? new Date() : null,
      },
    });
  }
  const first = definition.steps[0];
  if (first?.slaHours) {
    const stepRow = await prisma.workflowInstanceStep.findFirst({
      where: { instanceId: instance.id, stepCode: first.stepCode },
    });
    if (stepRow) {
      await startSLA({
        claimId,
        workflowStepId: first.id,
        workflowInstanceStepId: stepRow.id,
        label: first.name,
        slaHours: first.slaHours,
      });
    }
  }
  await recordClaimEvent({
    claimId, type: "system",
    summary: `Workflow started: ${definition.name}`,
    data: { source: "workflow_engine", definitionId: definition.id },
  }).catch(() => {});
  return prisma.workflowInstance.findUnique({
    where: { id: instance.id },
    include: { steps: true },
  });
}

/** Advance the workflow on an event. Returns the updated instance or null. */
export async function processWorkflowEvent(event: WorkflowEvent) {
  const instance = await ensureWorkflowInstance(event.claimId);
  if (!instance || instance.status !== "active") return null;

  const defSteps = await definitionSteps(instance);
  const defByCode = new Map(defSteps.map((s) => [s.stepCode, s]));
  const ordered = [...instance.steps].sort(
    (a, b) => (defByCode.get(a.stepCode)?.sequence ?? 999) - (defByCode.get(b.stepCode)?.sequence ?? 999),
  );
  const activeStep = ordered.find((s) => s.status === "active");
  if (!activeStep) return instance;

  const defStep = defByCode.get(activeStep.stepCode);
  const triggerMatch = defStep?.triggerType === event.type;
  const conditions = await evaluateStepConditions(defStep?.completionConditions ?? null, event.claimId);

  if (!triggerMatch && !conditions.satisfied) return instance;

  const now = new Date();
  await prisma.workflowInstanceStep.update({
    where: { id: activeStep.id },
    data: { status: "completed", completedAt: now },
  });
  await completeSLAsForStep(activeStep.id);

  // Activate next pending step (in definition order).
  const next = ordered.find((s) => s.status === "pending");
  if (next) {
    const nextDef = defByCode.get(next.stepCode);
    await prisma.workflowInstanceStep.update({
      where: { id: next.id },
      data: { status: "active", startedAt: now },
    });
    await prisma.workflowInstance.update({
      where: { id: instance.id },
      data: { currentStage: next.stepCode },
    });
    if (nextDef?.slaHours) {
      await startSLA({
        claimId: event.claimId,
        workflowStepId: nextDef.id,
        workflowInstanceStepId: next.id,
        label: nextDef.name,
        slaHours: nextDef.slaHours,
      });
    }
  } else {
    await prisma.workflowInstance.update({
      where: { id: instance.id },
      data: { status: "completed", completedAt: now },
    });
  }

  await recordClaimEvent({
    claimId: event.claimId,
    type: "system",
    summary: `Workflow: ${activeStep.stepCode} → ${next?.stepCode ?? "completed"} (${event.type})`,
    data: { source: "workflow_engine", event: event.type, step: activeStep.stepCode },
  }).catch(() => {});

  await maybeTransitionClaimStatus(event.claimId, activeStep.stepCode, event.source ?? "system");
  return prisma.workflowInstance.findUnique({ where: { id: instance.id }, include: { steps: true } });
}

/** Map completed workflow steps to claim status transitions. */
async function maybeTransitionClaimStatus(claimId: string, stepCode: string, source: string) {
  const mapping: Record<string, { to: string; description: string }> = {
    intake: { to: "readiness", description: "Claim entered readiness" },
    readiness: { to: "review", description: "Readiness assessed" },
    document_collection: { to: "ready_for_submission", description: "Documents verified" },
    submission_prep: { to: "submitted", description: "Claim submitted" },
    insurer_review: { to: "under_review", description: "Under insurer review" },
    decision: { to: "resolved", description: "Decision received" },
    resolution: { to: "closed", description: "Claim closed" },
  };
  const m = mapping[stepCode];
  if (!m) return;
  const claim = await prisma.claim.findUnique({ where: { id: claimId }, select: { status: true } });
  if (!claim) return;
  const result = canTransition(claim.status, m.to, source);
  if (!result.allowed) return;
  await prisma.claim.update({ where: { id: claimId }, data: { status: m.to } });
  await recordClaimEvent({
    claimId, type: "status_change",
    summary: `Status: ${claim.status} → ${m.to}`,
    data: { source: "workflow_engine", stepCode, transition: m.description },
  }).catch(() => {});
}
