import { prisma } from "@workspace/db-prisma";

/** Deterministic coverage summary from stored policy fields and clause hints. */
export async function getCoverageSummary(policyId: string) {
  const policy = await prisma.insurancePolicy.findUnique({
    where: { id: policyId },
    include: { clauses: { select: { id: true, title: true, aiSummary: true, verificationStatus: true } } },
  });
  if (!policy) return null;

  const coverage = (policy.coverageSummary ?? {}) as Record<string, unknown>;
  const hints = Array.isArray(coverage.hints) ? (coverage.hints as string[]) : [];
  const clauseTitles = policy.clauses
    .filter((c) => c.verificationStatus === "verified")
    .map((c) => c.title ?? c.aiSummary)
    .filter((t): t is string => !!t)
    .slice(0, 20);

  return {
    policyNumber: policy.policyNumber,
    policyType: policy.policyType,
    status: policy.status,
    effectiveFrom: policy.effectiveFrom,
    effectiveTo: policy.effectiveTo,
    sumInsured: policy.sumInsured?.toString() ?? null,
    currency: policy.currency,
    coverageHints: hints,
    verifiedClauses: clauseTitles,
    totalClauses: policy.clauses.length,
  };
}
