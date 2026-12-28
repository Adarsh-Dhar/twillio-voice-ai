import type { CheckResult } from "./readinessRules";
import type { ReadinessScore } from "./readinessScoring";

export interface ReadinessReport {
  status: ReadinessScore["readinessStatus"];
  score: number;
  counts: {
    passed: number;
    blockers: number;
    warnings: number;
    needsReview: number;
    notApplicable: number;
  };
  checks: CheckResult[];
  outstandingBlockers: CheckResult[];
  recommendedNextSteps: string[];
}

/** Human-readable report assembled from check results. */
export function buildReadinessReport(checks: CheckResult[], score: ReadinessScore): ReadinessReport {
  const outstandingBlockers = checks.filter((c) => c.severity === "blocker" && ["failed", "needs_review"].includes(c.status));
  const recommendedNextSteps = [
    ...outstandingBlockers.map((c) => c.recommendedAction).filter((s): s is string => !!s),
    ...checks
      .filter((c) => c.severity === "warning" && ["failed", "warning", "needs_review"].includes(c.status))
      .slice(0, 3)
      .map((c) => c.recommendedAction)
      .filter((s): s is string => !!s),
  ].slice(0, 8);

  return {
    status: score.readinessStatus,
    score: score.score,
    counts: {
      passed: score.passed,
      blockers: score.blockerCount,
      warnings: score.warningCount,
      needsReview: score.needsReview,
      notApplicable: score.notApplicable,
    },
    checks,
    outstandingBlockers,
    recommendedNextSteps,
  };
}
