import type { CheckResult } from "./readinessRules";

export interface ReadinessScore {
  /** 0-100. Blockers and failures weigh most; informational checks least. */
  score: number;
  passed: number;
  failed: number;
  warnings: number;
  needsReview: number;
  notApplicable: number;
  blockerCount: number;
  warningCount: number;
  readinessStatus: "ready" | "needs_attention" | "not_ready";
}

const SEVERITY_WEIGHT: Record<string, number> = { blocker: 3, warning: 2, info: 1 };

/**
 * Deterministic scoring: each check contributes weight * statusFactor.
 * failed=0, warning=0.5, needs_review=0.4, not_applicable=excluded,
 * passed=1. Score is the weighted pass ratio.
 */
export function scoreChecks(checks: CheckResult[]): ReadinessScore {
  let earned = 0;
  let possible = 0;
  const counts = { passed: 0, failed: 0, warnings: 0, needsReview: 0, notApplicable: 0 };
  let blockerCount = 0;
  let warningCount = 0;

  for (const c of checks) {
    if (c.status === "not_applicable") { counts.notApplicable++; continue; }
    const w = SEVERITY_WEIGHT[c.severity] ?? 1;
    possible += w;
    switch (c.status) {
      case "passed": earned += w; counts.passed++; break;
      case "failed": counts.failed++; break;
      case "warning": earned += w * 0.5; counts.warnings++; break;
      case "needs_review": earned += w * 0.4; counts.needsReview++; break;
    }
    if (c.severity === "blocker" && ["failed", "needs_review"].includes(c.status)) blockerCount++;
    if (c.severity === "warning" && ["failed", "warning", "needs_review"].includes(c.status)) warningCount++;
  }

  const score = possible === 0 ? 0 : Math.round((earned / possible) * 100);
  const readinessStatus =
    blockerCount > 0 ? "not_ready" :
    counts.failed > 0 || counts.warnings > 0 || counts.needsReview > 0 ? "needs_attention" :
    "ready";

  return { score, ...counts, blockerCount, warningCount, readinessStatus };
}
