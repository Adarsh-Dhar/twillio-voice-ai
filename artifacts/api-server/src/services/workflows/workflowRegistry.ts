import { prisma } from "@workspace/db-prisma";

/**
 * Built-in workflow definitions. Different claim types follow different
 * processes — cashless has pre-authorization, reimbursement doesn't.
 * Definitions are seeded idempotently; custom templates can be added via DB.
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
  { stepCode: "insurer_review", name: "Insurer review", triggerType: "insurer.decision", slaHours: 720 },
  { stepCode: "decision", name: "Decision & settlement", triggerType: "settlement.received", slaHours: null },
  { stepCode: "resolution", name: "Resolution & closure", triggerType: "claim.closed", slaHours: null },
];

const CASHLESS_STEPS: StepSeed[] = [
  { stepCode: "intake", name: "Claim intake", triggerType: "claim.created", slaHours: null },
  { stepCode: "pre_authorization", name: "Pre-authorization", triggerType: "preauth.received", slaHours: 24 },
  { stepCode: "treatment", name: "Treatment & documentation", triggerType: "treatment.completed", slaHours: null },
  { stepCode: "submission", name: "Claim submission", triggerType: "claim.submitted", slaHours: 72 },
  { stepCode: "settlement", name: "Settlement", triggerType: "settlement.received", slaHours: 720 },
  { stepCode: "resolution", name: "Resolution & closure", triggerType: "claim.closed", slaHours: null },
];

export async function seedWorkflowDefinitions() {
  const defs = [
    { name: "Reimbursement claim", claimType: "reimbursement", steps: REIMBURSEMENT_STEPS },
    { name: "Cashless claim", claimType: "cashless", steps: CASHLESS_STEPS },
    { name: "Generic claim", claimType: "generic", steps: REIMBURSEMENT_STEPS },
  ];
  for (const def of defs) {
    const existing = await prisma.workflowDefinition.findFirst({
      where: { claimType: def.claimType, status: "active" },
    });
    if (existing) continue;
    await prisma.workflowDefinition.create({
      data: {
        name: def.name,
        claimType: def.claimType,
        version: 1,
        status: "active",
        steps: {
          create: def.steps.map((s, i) => ({
            stepCode: s.stepCode,
            name: s.name,
            sequence: i + 1,
            triggerType: s.triggerType,
            slaHours: s.slaHours,
          })),
        },
      },
    });
  }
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
