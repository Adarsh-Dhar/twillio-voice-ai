import { prisma } from "@workspace/db-prisma";
import { logger } from "../../lib/logger";
import { recordClaimEvent } from "../events/claimEvents";
import { selectReadinessTemplate, ensureGenericTemplate } from "./readinessTemplates";
import { evaluateRequirement } from "./readinessEvaluator";
import type { ClaimSnapshot, CheckResult } from "./readinessRules";
import { scoreChecks } from "./readinessScoring";
import { buildReadinessReport } from "./readinessReports";
import { enqueueWorkflowEvent } from "../workflows/workflowEventService";

/** Load everything the deterministic checks need, in one pass. */
export async function loadClaimSnapshot(claimId: string): Promise<ClaimSnapshot | null> {
  const claim = await prisma.claim.findUnique({
    where: { id: claimId },
    include: {
      policy: {
        select: {
          id: true, status: true, policyNumber: true, effectiveFrom: true, effectiveTo: true,
          sumInsured: true, currency: true, jurisdiction: true, product: true,
          insurerDirectoryId: true,
          insurerContact: { select: { name: true, business: true } },
        },
      },
      files: { select: { id: true, filename: true, documentType: true, processingStatus: true } },
      evidenceRequirements: { select: { id: true, code: true, title: true, status: true, responsiblePartyId: true, sourceFileId: true } },
      extractedFacts: { select: { factKey: true, normalizedValue: true, value: true, verificationStatus: true, currency: true, fileId: true, sourcePage: true, sourceQuote: true } },
      parties: { select: { id: true, role: true, name: true } },
      disputes: { select: { id: true, status: true } },
    },
  });
  if (!claim) return null;

  return {
    claim: {
      id: claim.id,
      claimNumber: claim.claimNumber,
      claimType: claim.claimType,
      claimAmount: claim.claimAmount,
      settlementAmount: claim.settlementAmount,
      status: claim.status,
      policyNumber: claim.policyNumber,
      policyId: claim.policyId,
    },
    policy: claim.policy
      ? {
          id: claim.policy.id,
          status: claim.policy.status,
          policyNumber: claim.policy.policyNumber,
          effectiveFrom: claim.policy.effectiveFrom,
          effectiveTo: claim.policy.effectiveTo,
          sumInsured: claim.policy.sumInsured?.toString() ?? null,
          currency: claim.policy.currency,
          insurerName: claim.policy.insurerContact.business ?? claim.policy.insurerContact.name ?? null,
        }
      : null,
    files: claim.files,
    evidence: claim.evidenceRequirements,
    facts: claim.extractedFacts.map((f) => ({
      factKey: f.factKey,
      normalizedValue: f.normalizedValue ?? (typeof f.value === "string" ? f.value : null),
      verificationStatus: f.verificationStatus,
      currency: f.currency ?? null,
      fileId: f.fileId ?? null,
      sourcePage: f.sourcePage ?? null,
      sourceQuote: f.sourceQuote ?? null,
    })),
    parties: claim.parties,
    disputes: claim.disputes,
  };
}

export interface RunAssessmentResult {
  assessmentId: string;
  assessmentVersion: number;
  readinessStatus: string;
  readinessScore: number;
  blockerCount: number;
  warningCount: number;
  report: ReturnType<typeof buildReadinessReport>;
  template: { id: string | null; source: string; name: string; version: number };
}

/**
 * Run a full readiness assessment: select template -> evaluate checks ->
 * score -> persist versioned assessment + checks -> record claim event.
 * History is preserved: every run creates a new assessmentVersion.
 */
export async function runReadinessAssessment(opts: {
  claimId: string;
  triggerEvent?: string;
  policyVersionId?: string | null;
}): Promise<RunAssessmentResult | null> {
  const snap = await loadClaimSnapshot(opts.claimId);
  if (!snap) return null;

  await ensureGenericTemplate().catch(() => null);

  // Resolve policy-level template selectors.
  const policyRow = snap.claim.policyId
    ? await prisma.insurancePolicy.findUnique({
        where: { id: snap.claim.policyId },
        select: { jurisdiction: true, product: true, insurerDirectoryId: true, insurerContactId: true },
      })
    : null;

  const template = await selectReadinessTemplate({
    claimType: snap.claim.claimType,
    jurisdiction: policyRow?.jurisdiction ?? null,
    insurerDirectoryId: policyRow?.insurerDirectoryId ?? null,
    policyProduct: policyRow?.product ?? null,
  });

  const checks: CheckResult[] = template.requirements.map((req) => evaluateRequirement(req, snap));
  const score = scoreChecks(checks);
  const report = buildReadinessReport(checks, score);

  const last = await prisma.claimReadinessAssessment.findFirst({
    where: { claimId: opts.claimId },
    orderBy: { assessmentVersion: "desc" },
    select: { assessmentVersion: true },
  });
  const assessmentVersion = (last?.assessmentVersion ?? 0) + 1;

  // Assessment + workflow event commit atomically; the event worker advances
  // the workflow asynchronously (no fire-and-forget state mutation here).
  const assessment = await prisma.$transaction(async (tx) => {
    const created = await tx.claimReadinessAssessment.create({
      data: {
        claimId: opts.claimId,
        policyVersionId: opts.policyVersionId ?? null,
        templateId: template.id,
        assessmentVersion,
        readinessStatus: score.readinessStatus,
        readinessScore: score.score,
        blockerCount: score.blockerCount,
        warningCount: score.warningCount,
        assessmentSnapshot: report as unknown as object,
        triggerEvent: opts.triggerEvent ?? null,
        checks: {
          create: checks.map((c) => ({
            ruleCode: c.ruleCode,
            category: c.category,
            status: c.status,
            severity: c.severity,
            description: c.description,
            sourceReferences: c.sourceReferences ? (c.sourceReferences as object) : undefined,
            recommendedAction: c.recommendedAction ?? null,
          })),
        },
      },
      include: { checks: true },
    });
    await enqueueWorkflowEvent(tx, {
      claimId: opts.claimId,
      type: "readiness.completed",
      source: "system",
      idempotencyKey: `readiness.completed:${opts.claimId}:${assessmentVersion}`,
      payload: { assessmentId: created.id, score: score.score, readinessStatus: score.readinessStatus },
    });
    return created;
  });

  await recordClaimEvent({
    claimId: opts.claimId,
    type: "readiness_assessed",
    summary: `Readiness assessment v${assessmentVersion}: ${score.readinessStatus} (${score.score}/100, ${score.blockerCount} blockers)`,
    data: { source: "readiness_engine", assessmentId: assessment.id, score: score.score, blockers: score.blockerCount },
  }).catch(() => {});

  return {
    assessmentId: assessment.id,
    assessmentVersion,
    readinessStatus: score.readinessStatus,
    readinessScore: score.score,
    blockerCount: score.blockerCount,
    warningCount: score.warningCount,
    report,
    template: { id: template.id, source: template.source, name: template.name, version: template.version },
  };
}

/** Latest assessment for a claim (with checks). */
export async function getLatestAssessment(claimId: string) {
  return prisma.claimReadinessAssessment.findFirst({
    where: { claimId },
    orderBy: [{ assessmentVersion: "desc" }],
    include: { checks: true, template: { select: { id: true, claimType: true, version: true } } },
  });
}

export async function listAssessments(claimId: string) {
  return prisma.claimReadinessAssessment.findMany({
    where: { claimId },
    orderBy: { assessmentVersion: "desc" },
    select: {
      id: true, assessmentVersion: true, readinessStatus: true, readinessScore: true,
      blockerCount: true, warningCount: true, triggerEvent: true, createdAt: true,
    },
  });
}

/**
 * Fire-and-forget reassessment used by event triggers (document upload,
 * evidence verified, policy updated, claim edited). Never throws to callers.
 */
export function scheduleReadinessReassessment(claimId: string, triggerEvent: string) {
  setImmediate(() => {
    runReadinessAssessment({ claimId, triggerEvent }).catch((err) =>
      logger.warn({ err: (err as Error).message, claimId }, "readiness reassessment failed"),
    );
  });
}
