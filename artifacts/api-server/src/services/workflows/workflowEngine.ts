import { prisma, Prisma } from "@workspace/db-prisma";
import { canTransition } from "./workflowTransitions";
import { selectWorkflowDefinition } from "./workflowRegistry";
import { evaluateStepConditions } from "./workflowEvaluator";
import { startSLA, completeSLAsForStep } from "./slaManager";
import { recordClaimEvent } from "../events/claimEvents";

/**
 * Workflow engine: deterministic, event-driven step advancement.
 * Instance steps carry only stepCode/status; names, triggers, conditions and
 * ordering come from the WorkflowStep definition rows.
 *
 * All mutations run inside a single transaction that first locks the Claim
 * row, so concurrent events for the same claim are serialized and workflow
 * progression, SLA clocks and claim status changes commit atomically.
 */

export interface WorkflowEvent {
  claimId: string;
  /** Trusted event type — see workflowEventTypes.ts. */
  type: string;
  /** Who/what produced the event — controls whether status transitions are allowed. */
  source?: "user" | "verified" | "system" | "integration";
  data?: Record<string, unknown>;
}

type InstanceWithSteps = Prisma.WorkflowInstanceGetPayload<{ include: { steps: true } }>;

type Tx = Prisma.TransactionClient;

/** Ordered definition steps for an instance. */
async function definitionSteps(
  db: Tx | typeof prisma,
  instance: InstanceWithSteps,
) {
  return db.workflowStep.findMany({
    where: { workflowDefinitionId: instance.workflowDefinitionId },
    orderBy: { sequence: "asc" },
  });
}

/**
 * Transactional core of ensureWorkflowInstance: the caller must already hold
 * (or acquire) the Claim row lock so concurrent creators cannot race.
 */
async function ensureWorkflowInstanceTx(tx: Tx, claimId: string) {
  const existing = await tx.workflowInstance.findFirst({
    where: { claimId, status: "active" },
    include: { steps: true },
  });
  if (existing) return existing;

  const claim = await tx.claim.findUnique({ where: { id: claimId } });
  if (!claim) return null;

  const policy = claim.policyId
    ? await tx.insurancePolicy.findUnique({ where: { id: claim.policyId }, select: { insurerDirectoryId: true } })
    : null;
  const definition = await selectWorkflowDefinition(claim.claimType, policy?.insurerDirectoryId);
  if (!definition) return null;

  const instance = await tx.workflowInstance.create({
    data: {
      claimId,
      workflowDefinitionId: definition.id,
      currentStage: definition.steps[0]?.stepCode ?? null,
      status: "active",
    },
  });
  for (const step of definition.steps) {
    await tx.workflowInstanceStep.create({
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
    const stepRow = await tx.workflowInstanceStep.findFirst({
      where: { instanceId: instance.id, stepCode: first.stepCode },
    });
    if (stepRow) {
      await startSLA(tx, {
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
  }, tx).catch(() => {});
  return tx.workflowInstance.findUnique({
    where: { id: instance.id },
    include: { steps: true },
  });
}

/**
 * Ensure an active workflow instance exists for the claim.
 * Locks the Claim row first so concurrent callers cannot create duplicates.
 */
export async function ensureWorkflowInstance(claimId: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT "id" FROM "Claim" WHERE "id" = ${claimId} FOR UPDATE`;
    return ensureWorkflowInstanceTx(tx, claimId);
  });
}

/**
 * Advance the workflow on an event. Returns the updated instance or null.
 *
 * Idempotency: the caller (workflowEventWorker) processes each outbox row
 * exactly once; inside the transaction the active step row is locked and
 * re-checked so a retried/concurrent event cannot complete it twice. A step
 * only completes when the event type matches its trigger AND its
 * deterministic completion conditions are satisfied.
 */
export async function processWorkflowEvent(event: WorkflowEvent) {
  return prisma.$transaction(async (tx) => {
    // Serialize all workflow mutations for this claim.
    const lockedClaims = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "Claim" WHERE "id" = ${event.claimId} FOR UPDATE
    `;
    if (lockedClaims.length === 0) return null;

    let instance = await tx.workflowInstance.findFirst({
      where: { claimId: event.claimId, status: "active" },
      include: { steps: true },
    });
    if (!instance) {
      instance = (await ensureWorkflowInstanceTx(tx, event.claimId)) as InstanceWithSteps | null;
    }
    if (!instance || instance.status !== "active") return instance ?? null;

    const defSteps = await definitionSteps(tx, instance);
    const defByCode = new Map(defSteps.map((s) => [s.stepCode, s]));
    const ordered = [...instance.steps].sort(
      (a, b) => (defByCode.get(a.stepCode)?.sequence ?? 999) - (defByCode.get(b.stepCode)?.sequence ?? 999),
    );
    const activeStep = ordered.find((s) => s.status === "active");
    if (!activeStep) return instance;

    // An unsuccessful readiness assessment must not advance the workflow —
    // the readiness step stays active until a later assessment returns ready.
    if (
      event.type === "readiness.completed" &&
      event.data?.readinessStatus !== "ready"
    ) {
      return instance;
    }

    const defStep = defByCode.get(activeStep.stepCode);
    const triggerMatch = defStep?.triggerType === event.type;
    const hasTrigger = typeof defStep?.triggerType === "string" && defStep.triggerType.length > 0;
    if (hasTrigger && !triggerMatch) return instance;

    const conditions = await evaluateStepConditions(defStep?.completionConditions ?? null, event.claimId, tx);
    if (!conditions.satisfied) return instance;

    const now = new Date();
    // Lock the step row and confirm it is still active — guards against a
    // duplicate event completing the same step twice.
    const stepRows = await tx.$queryRaw<{ status: string }[]>`
      SELECT "status" FROM "WorkflowInstanceStep" WHERE "id" = ${activeStep.id} FOR UPDATE
    `;
    if (stepRows[0]?.status !== "active") return instance;

    await tx.workflowInstanceStep.update({
      where: { id: activeStep.id },
      data: { status: "completed", completedAt: now },
    });
    await completeSLAsForStep(activeStep.id, tx);

    // Activate next pending step (in definition order).
    const next = ordered.find((s) => s.status === "pending");
    if (next) {
      const nextDef = defByCode.get(next.stepCode);
      await tx.workflowInstanceStep.update({
        where: { id: next.id },
        data: { status: "active", startedAt: now },
      });
      await tx.workflowInstance.update({
        where: { id: instance.id },
        data: { currentStage: next.stepCode },
      });
      if (nextDef?.slaHours) {
        await startSLA(tx, {
          claimId: event.claimId,
          workflowStepId: nextDef.id,
          workflowInstanceStepId: next.id,
          label: nextDef.name,
          slaHours: nextDef.slaHours,
        });
      }
    } else {
      await tx.workflowInstance.update({
        where: { id: instance.id },
        data: { status: "completed", completedAt: now },
      });
    }

    await recordClaimEvent({
      claimId: event.claimId,
      type: "system",
      summary: `Workflow: ${activeStep.stepCode} → ${next?.stepCode ?? "completed"} (${event.type})`,
      data: { source: "workflow_engine", event: event.type, step: activeStep.stepCode },
    }, tx).catch(() => {});

    await maybeTransitionClaimStatus(tx, event.claimId, activeStep.stepCode, event);
    return tx.workflowInstance.findUnique({ where: { id: instance.id }, include: { steps: true } });
  });
}

/**
 * Map workflow progress to claim status transitions.
 *
 * Event-driven mappings take precedence and use only validated payload
 * fields produced by trusted backend services — never request bodies:
 *   insurer.acknowledged → under_review
 *   insurer.decision     → approved | partially_approved | rejected
 *   settlement.received  → paid ONLY when paymentConfirmed === true
 *   claim.closed         → closed
 *   claim.submitted      → submitted
 * A settlement offer alone never marks the claim paid or resolved.
 */
async function maybeTransitionClaimStatus(tx: Tx, claimId: string, stepCode: string, event: WorkflowEvent) {
  let target: string | null = null;
  let description = "";
  switch (event.type) {
    case "insurer.acknowledged":
      target = "under_review";
      description = "Insurer acknowledged the claim";
      break;
    case "insurer.decision": {
      const d = event.data?.decision;
      if (d === "approved" || d === "partially_approved" || d === "rejected") {
        target = d;
        description = `Insurer decision: ${d}`;
      }
      break;
    }
    case "settlement.received":
      if (event.data?.paymentConfirmed === true) {
        target = "paid";
        description = "Payment confirmed received";
      }
      break;
    case "claim.closed":
      target = "closed";
      description = "Claim closed";
      break;
    case "claim.submitted":
      target = "submitted";
      description = "Claim submitted";
      break;
    default: {
      // Step-based fallback for events without a dedicated status mapping.
      const mapping: Record<string, { to: string; description: string }> = {
        intake: { to: "readiness", description: "Claim entered readiness" },
        readiness: { to: "review", description: "Readiness assessed" },
        document_collection: { to: "ready_for_submission", description: "Documents verified" },
        submission_prep: { to: "submitted", description: "Claim submitted" },
        resolution: { to: "closed", description: "Claim closed" },
      };
      const m = mapping[stepCode];
      if (m) { target = m.to; description = m.description; }
    }
  }
  if (!target) return;
  const claim = await tx.claim.findUnique({ where: { id: claimId }, select: { status: true } });
  if (!claim) return;
  const result = canTransition(claim.status, target, event.source ?? "system");
  if (!result.allowed) return;
  await tx.claim.update({ where: { id: claimId }, data: { status: target } });
  await recordClaimEvent({
    claimId, type: "status_change",
    summary: `Status: ${claim.status} → ${target}`,
    data: { source: "workflow_engine", stepCode, event: event.type, transition: description },
  }, tx).catch(() => {});
}
