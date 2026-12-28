import { prisma } from "@workspace/db-prisma";
import { evaluateClaimCoverage, type CoverageEvaluationResult } from "./coverageEvaluation";
import { versionForDate } from "./policyVersioning";

export interface CoverageApplicabilityReport extends CoverageEvaluationResult {
  policyVersionId: string | null;
  versionNumber: number | null;
  ruleCount: number;
}

/**
 * Claim-specific coverage evaluation with persistence.
 * Stores a CoverageAssessment row so every evaluation is auditable, and links
 * the contributing CoverageRule rows.
 */
export async function assessClaimCoverage(opts: {
  claimId: string;
  versionId?: string;
  at?: Date;
  persist?: boolean;
}): Promise<CoverageApplicabilityReport | null> {
  const result = await evaluateClaimCoverage(opts);
  if (!result) return null;

  const claim = await prisma.claim.findUnique({
    where: { id: opts.claimId },
    select: { policyId: true },
  });
  const version = claim?.policyId
    ? (opts.versionId
        ? await prisma.policyVersion.findUnique({ where: { id: opts.versionId } })
        : await versionForDate(claim.policyId, opts.at ?? new Date()))
    : null;

  let assessmentId: string | null = null;
  if (opts.persist !== false && version) {
    const matchedRuleIds = result.rulesEvaluated
      .filter((r) => ["matched", "excluded_hit", "limit_applies"].includes(r.result))
      .map((r) => r.ruleId);
    const created = await prisma.coverageAssessment.create({
      data: {
        claimId: opts.claimId,
        policyVersionId: version.id,
        assessment: result.assessment,
        confidence: result.confidence,
        rulesEvaluated: result.rulesEvaluated as object,
        explanation: result.explanation,
        sources: result.sources as object,
        rules: { connect: matchedRuleIds.map((id) => ({ id })) },
      },
    });
    assessmentId = created.id;
  }

  const ruleCount = version
    ? await prisma.coverageRule.count({ where: { policyVersionId: version.id } })
    : 0;

  return {
    ...result,
    policyVersionId: version?.id ?? null,
    versionNumber: version?.versionNumber ?? null,
    ruleCount,
    ...(assessmentId ? { assessmentId } : {}),
  } as CoverageApplicabilityReport & { assessmentId?: string };
}
