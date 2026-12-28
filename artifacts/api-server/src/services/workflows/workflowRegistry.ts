import { prisma } from "@workspace/db-prisma";

/**
 * Built-in workflow definitions. Different claim types follow different
 * processes — cashless has pre-authorization, reimbursement doesn't.
 *
 * Definitions are versioned: when the canonical step sequence changes, a NEW
 * WorkflowDefinition version is published and superseded versions are retired.
 * Existing workflow instances keep pointing at the definition they were
 * created with — published definitions are never mutated in place.
 */

interface StepSeed {
  stepCode: string;
  name: string;
  triggerType: string | null;
  slaHours: number | null;
}

const REIMBURSEMENT_STEPS: StepSeed[] = [
  { stepCode: "intake", name: "Claim intake", triggerType: "claim.created", slaHours: null },
  { stepCode: "readiness", name: "Readiness assessment", triggerType: "readiness.completed", slaHours: 24 },
  { stepCode: "document_collection", name: "Document collection", triggerType: "evidence.all_verified", slaHours: 168 },
  { stepCode: "submission_prep", name: "Submission preparation", triggerType: "claim.submitted", slaHours: 72 },
  { stepCode: "insurer_acknowledgement", name: "Insurer acknowledgement", triggerType: "insurer.acknowledged", slaHours: 24 },
  { stepCode: "insurer_decision", name: "Insurer decision", triggerType: "insurer.decision", slaHours: 720 },
  { stepCode: "settlement", name: "Settlement", triggerType: "settlement.received", slaHours: null },
  { stepCode: "dispute", name: "Dispute resolution", triggerType: "claim.dispute_opened", slaHours: 72 },
  { stepCode: "resolution", name: "Resolution and closure", triggerType: "claim.closed", slaHours: null },
];

const CASHLESS_STEPS: StepSeed[] = [
  { stepCode: "intake", name: "Claim intake", triggerType: "claim.created", slaHours: null },
  { stepCode: "pre_authorization", name: "Pre-authorization", triggerType: "preauth.received", slaHours: 24 },
  { stepCode: "treatment", name: "Treatment & documentation", triggerType: "treatment.completed", slaHours: null },
  { stepCode: "submission", name: "Claim submission", triggerType: "claim.submitted", slaHours: 72 },
  { stepCode: "insurer_acknowledgement", name: "Insurer acknowledgement", triggerType: "insurer.acknowledged", slaHours: 24 },
  { stepCode: "insurer_decision", name: "Insurer decision", triggerType: "insurer.decision", slaHours: 720 },
  { stepCode: "settlement", name: "Settlement", triggerType: "settlement.received", slaHours: null },
  { stepCode: "dispute", name: "Dispute resolution", triggerType: "claim.dispute_opened", slaHours: 72 },
  { stepCode: "resolution", name: "Resolution and closure", triggerType: "claim.closed", slaHours: null },
];

function sameSequence(
  defSteps: { stepCode: string; sequence: number; triggerType: string | null; slaHours: number | null }[],
  steps: StepSeed[],
) {
  const ordered = [...defSteps].sort((a, b) => a.sequence - b.sequence);
  if (ordered.length !== steps.length) return false;
  return steps.every((s, i) => {
    const row = ordered[i];
    return row.stepCode === s.stepCode && row.triggerType === s.triggerType && row.slaHours === s.slaHours;
  });
}

/**
 * Ensure an active definition matching `steps` exists for `claimType`.
 * If active built-in definitions carry an older sequence, they are retired
 * and a new version is published. Insurer-specific definitions are untouched.
 */
async function ensureDefinition(name: string, claimType: string, steps: StepSeed[]) {
  const active = await prisma.workflowDefinition.findMany({
    where: { claimType, status: "active", insurerId: null },
    include: { steps: true },
  });
  if (active.some((d) => sameSequence(d.steps, steps))) return;

  const max = await prisma.workflowDefinition.aggregate({
    where: { claimType },
    _max: { version: true },
  });
  const version = (max._max.version ?? 0) + 1;

  await prisma.$transaction(async (tx) => {
    for (const d of active) {
      await tx.workflowDefinition.update({ where: { id: d.id }, data: { status: "retired" } });
    }
    await tx.workflowDefinition.create({
      data: {
        name,
        claimType,
        version,
        status: "active",
        steps: {
          create: steps.map((s, i) => ({
            stepCode: s.stepCode,
            name: s.name,
            sequence: i + 1,
            triggerType: s.triggerType,
            slaHours: s.slaHours,
          })),
        },
      },
    });
  });
}

export async function seedWorkflowDefinitions() {
  await ensureDefinition("Reimbursement claim", "reimbursement", REIMBURSEMENT_STEPS);
  await ensureDefinition("Cashless claim", "cashless", CASHLESS_STEPS);
  await ensureDefinition("Generic claim", "generic", REIMBURSEMENT_STEPS);
}

/** Pick the best definition for a claim. */
export async function selectWorkflowDefinition(claimType: string | null, insurerDirectoryId?: string | null) {
  await seedWorkflowDefinitions();
  const defs = await prisma.workflowDefinition.findMany({
    where: { status: "active", ...(insurerDirectoryId ? { OR: [{ insurerId: insurerDirectoryId }, { insurerId: null }] } : {}) },
    include: { steps: { orderBy: { sequence: "asc" } } },
  });
  const exact = defs.find((d) => d.claimType === claimType);
  const generic = defs.find((d) => d.claimType === "generic");
  const chosen = exact ?? generic ?? defs[0];
  return chosen ?? null;
}
