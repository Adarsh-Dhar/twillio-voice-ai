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

/**
 * Explicit processing outcome so the worker can distinguish an event that
 * advanced the workflow from one that was ignored (did not match the active
 * step) or deferred (matched but blocked — worth retrying later).
 */
export type WorkflowEventResult = {
  outcome: "applied" | "deferred" | "ignored";
  reason?: string;
  instance: InstanceWithSteps | null;
} | null;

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
  // Essential transactional write — a failure rolls back instance creation.
  await recordClaimEvent({
    claimId, type: "system",
    summary: `Workflow started: ${definition.name}`,
    data: { source: "workflow_engine", definitionId: definition.id },
  }, tx);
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
type InstanceStep = InstanceWithSteps["steps"][number];
type DefStep = Awaited<ReturnType<typeof definitionSteps>>[number];

interface AdvanceContext {
  tx: Tx;
  instance: InstanceWithSteps;
  ordered: InstanceStep[];
  defByCode: Map<string, DefStep>;
  claimId: string;
  event: WorkflowEvent;
  now: Date;
}

const INSURER_DECISIONS = ["approved", "partially_approved", "rejected"];

/**
 * Complete the currently active step (locked + re-checked), complete its
 * SLAs, then activate the correct successor — branch-aware after an insurer
 * decision, terminal on an explicit claim.closed. Mutates the in-memory
 * step rows so subsequent selections see fresh statuses.
 * Returns false when the step was no longer active (lost the race).
 */
async function completeActiveStep(
  ctx: AdvanceContext,
  activeStep: InstanceStep,
): Promise<boolean> {
  const { tx, instance, ordered, defByCode, claimId, event, now } = ctx;

  const stepRows = await tx.$queryRaw<{ status: string }[]>`
    SELECT "status" FROM "WorkflowInstanceStep" WHERE "id" = ${activeStep.id} FOR UPDATE
  `;
  if (stepRows[0]?.status !== "active") return false;

  await tx.workflowInstanceStep.update({
    where: { id: activeStep.id },
    data: { status: "completed", completedAt: now },
  });
  activeStep.status = "completed";
  await completeSLAsForStep(activeStep.id, tx);

  let next: InstanceStep | undefined;

  if (event.type === "claim.closed") {
    // An explicit user close terminates the workflow from ANY active stage —
    // remaining pending steps are abandoned, not awaited.
    for (const s of ordered) {
      if (s.status === "pending") {
        await tx.workflowInstanceStep.update({ where: { id: s.id }, data: { status: "skipped" } });
        s.status = "skipped";
      }
    }
  } else if (activeStep.stepCode === "insurer_decision") {
    // Branch-aware successor: approved/partial → settlement, rejected →
    // dispute. The untaken branch is skipped, preserving history.
    const decision = event.data?.decision;
    const targetCode =
      decision === "rejected"
        ? "dispute"
        : decision === "approved" || decision === "partially_approved"
          ? "settlement"
          : null;
    if (!targetCode) throw new Error("Invalid insurer decision");
    const skippedCode = targetCode === "dispute" ? "settlement" : "dispute";
    const skippedStep = ordered.find((s) => s.stepCode === skippedCode && s.status === "pending");
    if (skippedStep) {
      await tx.workflowInstanceStep.update({ where: { id: skippedStep.id }, data: { status: "skipped" } });
      skippedStep.status = "skipped";
    }
    next = ordered.find((s) => s.stepCode === targetCode && s.status === "pending");
  } else {
    // Activate next pending step (in definition order).
    next = ordered.find((s) => s.status === "pending");
  }

  if (next) {
    const nextDef = defByCode.get(next.stepCode);
    await tx.workflowInstanceStep.update({
      where: { id: next.id },
      data: { status: "active", startedAt: now },
    });
    next.status = "active";
    await tx.workflowInstance.update({
      where: { id: instance.id },
      data: { currentStage: next.stepCode },
    });
    if (nextDef?.slaHours) {
      await startSLA(tx, {
        claimId,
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

  // Essential transactional write — a failure rolls back the step change.
  await recordClaimEvent({
    claimId,
    type: "system",
    summary: `Workflow: ${activeStep.stepCode} → ${next?.stepCode ?? "completed"} (${event.type})`,
    data: { source: "workflow_engine", event: event.type, step: activeStep.stepCode },
  }, tx);

  await maybeTransitionClaimStatus(tx, claimId, activeStep.stepCode, event);
  return true;
}

export async function processWorkflowEvent(event: WorkflowEvent): Promise<WorkflowEventResult> {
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
    if (!instance || instance.status !== "active") {
      return { outcome: "ignored", reason: "no active workflow instance", instance: instance ?? null };
    }

    const defSteps = await definitionSteps(tx, instance);
    const defByCode = new Map(defSteps.map((s) => [s.stepCode, s]));
    const ordered = [...instance.steps].sort(
      (a, b) => (defByCode.get(a.stepCode)?.sequence ?? 999) - (defByCode.get(b.stepCode)?.sequence ?? 999),
    );
    let activeStep = ordered.find((s) => s.status === "active");
    if (!activeStep) return { outcome: "ignored", reason: "no active workflow step", instance };

    // An unsuccessful readiness assessment must not advance the workflow —
    // the readiness step stays active until a later assessment returns ready.
    if (
      event.type === "readiness.completed" &&
      event.data?.readinessStatus !== "ready"
    ) {
      return { outcome: "deferred", reason: "readiness assessment is not ready", instance };
    }

    // Defensive guard: only an explicitly approved pre-authorization may
    // complete the pre-authorization step. Pending/rejected results are
    // retained on the timeline but never advance to treatment.
    if (
      event.type === "preauth.received" &&
      event.data?.status !== "approved"
    ) {
      return { outcome: "deferred", reason: "pre-authorization is not approved", instance };
    }

    const now = new Date();
    const ctx: AdvanceContext = { tx, instance, ordered, defByCode, claimId: event.claimId, event, now };
    const reload = () =>
      tx.workflowInstance.findUnique({ where: { id: instance.id }, include: { steps: true } });

    // Narrowly-scoped out-of-order handling: an insurer decision arriving
    // while acknowledgement is still active proves the claim was received —
    // complete acknowledgement, then process the same event against the
    // insurer_decision step it activates. No other step may be skipped.
    const decisionBeforeAcknowledgement =
      activeStep.stepCode === "insurer_acknowledgement" &&
      event.type === "insurer.decision" &&
      INSURER_DECISIONS.includes(String(event.data?.decision));

    // An explicit user close terminates the workflow from any active stage.
    const terminalClose = event.type === "claim.closed";

    // A policyholder can dispute a partial settlement while the settlement
    // step is still active. The dispute must reference a real dispute on a
    // claim in a decision/settlement state — disputes are never allowed to
    // hijack arbitrary workflow stages.
    const disputeFromSettlement =
      activeStep.stepCode === "settlement" && event.type === "claim.dispute_opened";

    let settlementDisputeValid = false;
    if (disputeFromSettlement) {
      const disputeId = typeof event.data?.disputeId === "string" ? event.data.disputeId : null;
      const claimRow = await tx.claim.findUnique({
        where: { id: event.claimId },
        select: { status: true },
      });
      const disputable =
        claimRow !== null &&
        ["approved", "partially_approved", "rejected", "dispute"].includes(claimRow.status);
      settlementDisputeValid =
        disputable &&
        disputeId !== null &&
        (await tx.claimDispute.findFirst({
          where: { id: disputeId, claimId: event.claimId },
          select: { id: true },
        })) !== null;
      if (!settlementDisputeValid) {
        return {
          outcome: "ignored",
          reason: "claim.dispute_opened does not apply to the active settlement step",
          instance,
        };
      }
    }

    // A dispute-resolution event completes the dispute step — but only when a
    // real dispute on this claim has actually reached resolved/withdrawn.
    const disputeResolution =
      activeStep.stepCode === "dispute" && event.type === "claim.dispute_resolved";

    if (disputeResolution) {
      const disputeId = typeof event.data?.disputeId === "string" ? event.data.disputeId : null;
      const resolvedDispute =
        disputeId !== null &&
        (await tx.claimDispute.findFirst({
          where: {
            id: disputeId,
            claimId: event.claimId,
            status: { in: ["resolved", "withdrawn"] },
          },
          select: { id: true },
        })) !== null;
      if (!resolvedDispute) {
        return {
          outcome: "ignored",
          reason: "claim.dispute_resolved does not apply to the active dispute step",
          instance,
        };
      }
    }

    // Once a partial-settlement dispute has opened the dispute-resolution
    // window (settlement completed, dispute active), a further
    // claim.dispute_opened must not close it — only claim.dispute_resolved
    // can. The rejected-claim pathway is unaffected: there the settlement
    // step was skipped, and opening the dispute satisfies the step.
    const reopenDuringSettlementDispute =
      activeStep.stepCode === "dispute" &&
      event.type === "claim.dispute_opened" &&
      ordered.some((s) => s.stepCode === "settlement" && s.status === "completed");
    if (reopenDuringSettlementDispute) {
      return {
        outcome: "ignored",
        reason: "dispute already open — awaiting claim.dispute_resolved",
        instance,
      };
    }

    if (!decisionBeforeAcknowledgement && !terminalClose && !disputeFromSettlement && !disputeResolution) {
      const defStep = defByCode.get(activeStep.stepCode);
      const triggerMatch = defStep?.triggerType === event.type;
      const hasTrigger = typeof defStep?.triggerType === "string" && defStep.triggerType.length > 0;
      if (hasTrigger && !triggerMatch) {
        return {
          outcome: "ignored",
          reason: `event ${event.type} does not match active step ${activeStep.stepCode}`,
          instance,
        };
      }

      const conditions = await evaluateStepConditions(defStep?.completionConditions ?? null, event.claimId, tx);
      if (!conditions.satisfied) {
        return { outcome: "deferred", reason: "step completion conditions not satisfied", instance };
      }

      if (!(await completeActiveStep(ctx, activeStep))) {
        return { outcome: "ignored", reason: "active step is no longer active", instance };
      }
      return { outcome: "applied", instance: await reload() };
    }

    if (decisionBeforeAcknowledgement) {
      // 1. Complete the acknowledgement step (its SLA closes with it) and
      //    activate the next pending step — insurer_decision.
      if (!(await completeActiveStep(ctx, activeStep))) {
        return { outcome: "ignored", reason: "active step is no longer active", instance };
      }
      activeStep = ordered.find((s) => s.status === "active");
      if (!activeStep) return { outcome: "applied", instance: await reload() };

      // 2. Dispatch the same event against the newly activated step. If the
      //    activated step does not accept insurer.decision (custom
      //    definition), leave it for its own trigger event.
      const decisionDef = defByCode.get(activeStep.stepCode);
      if (decisionDef?.triggerType !== event.type) return { outcome: "applied", instance: await reload() };
      const conditions = await evaluateStepConditions(
        decisionDef.completionConditions ?? null, event.claimId, tx,
      );
      if (!conditions.satisfied) {
        return { outcome: "deferred", reason: "step completion conditions not satisfied", instance: await reload() };
      }
      if (!(await completeActiveStep(ctx, activeStep))) {
        return { outcome: "ignored", reason: "active step is no longer active", instance };
      }
      return { outcome: "applied", instance: await reload() };
    }

    if (disputeFromSettlement) {
      // 1. Revive the dispute step the insurer-decision branch skipped, so
      //    it becomes the settlement step's successor. History is preserved —
      //    the same step row transitions skipped → pending → active.
      const disputeStep = ordered.find((s) => s.stepCode === "dispute" && s.status === "skipped");
      if (disputeStep) {
        await tx.workflowInstanceStep.update({
          where: { id: disputeStep.id },
          data: { status: "pending" },
        });
        disputeStep.status = "pending";
      }

      // 2. Complete the settlement review step. Its successor is the revived
      //    dispute step, which stays ACTIVE for the dispute-resolution window
      //    — the 72h SLA starts now and this same claim.dispute_opened event
      //    must NOT complete it. The dispute step only completes on
      //    claim.dispute_resolved once the dispute is actually resolved or
      //    withdrawn, then the workflow continues to resolution.
      if (!(await completeActiveStep(ctx, activeStep))) {
        return { outcome: "ignored", reason: "settlement step is no longer active", instance };
      }
      return { outcome: "applied", instance: await reload() };
    }

    if (disputeResolution) {
      const defStep = defByCode.get(activeStep.stepCode);
      const conditions = await evaluateStepConditions(
        defStep?.completionConditions ?? null, event.claimId, tx,
      );
      if (!conditions.satisfied) {
        return { outcome: "deferred", reason: "step completion conditions not satisfied", instance };
      }
      if (!(await completeActiveStep(ctx, activeStep))) {
        return { outcome: "ignored", reason: "active step is no longer active", instance };
      }
      return { outcome: "applied", instance: await reload() };
    }

    // terminalClose: claim.closed bypasses trigger/condition checks and
    // completes the active step while abandoning all pending steps.
    if (!(await completeActiveStep(ctx, activeStep))) {
      return { outcome: "ignored", reason: "active step is no longer active", instance };
    }
    return { outcome: "applied", instance: await reload() };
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
 *   claim.dispute_resolved → resolved (guarded by canTransition)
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
    case "claim.dispute_resolved":
      target = "resolved";
      description = "Dispute resolved";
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
  // Essential transactional write — a failure rolls back the status change.
  await recordClaimEvent({
    claimId, type: "status_change",
    summary: `Status: ${claim.status} → ${target}`,
    data: { source: "workflow_engine", stepCode, event: event.type, transition: description },
  }, tx);
}
