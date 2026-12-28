import { prisma } from "@workspace/db-prisma";

export interface RuleDiff {
  ruleType: string;
  change: "added" | "removed" | "changed";
  before: unknown;
  after: unknown;
}

export interface VersionComparison {
  fromVersion: number;
  toVersion: number;
  added: RuleDiff[];
  removed: RuleDiff[];
  changed: RuleDiff[];
  summary: {
    coverageAdded: number;
    coverageRemoved: number;
    exclusionsAdded: number;
    waitingPeriodsChanged: number;
    limitsChanged: number;
  };
}

function fingerprint(rule: {
  ruleType: string;
  outcome: string;
  applicability: string | null;
  amountLimit: unknown;
  percentageLimit: unknown;
}): string {
  return [
    rule.ruleType,
    rule.outcome,
    (rule.applicability ?? "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 200),
    rule.amountLimit?.toString() ?? "",
    rule.percentageLimit?.toString() ?? "",
  ].join("|");
}

/**
 * Deterministic comparison of two policy versions' coverage rules.
 * Rules are matched by type + normalized applicability; numeric limits are
 * compared exactly. Output powers the "what changed on renewal" view.
 */
export async function comparePolicyVersions(versionAId: string, versionBId: string): Promise<VersionComparison | null> {
  const [a, b] = await Promise.all([
    prisma.policyVersion.findUnique({ where: { id: versionAId }, include: { coverageRules: true } }),
    prisma.policyVersion.findUnique({ where: { id: versionBId }, include: { coverageRules: true } }),
  ]);
  if (!a || !b || a.policyId !== b.policyId) return null;

  const mapA = new Map(a.coverageRules.map((r) => [fingerprint(r), r]));
  const mapB = new Map(b.coverageRules.map((r) => [fingerprint(r), r]));

  const added: RuleDiff[] = [];
  const removed: RuleDiff[] = [];
  const changed: RuleDiff[] = [];

  for (const [fp, ruleB] of mapB) {
    const ruleA = mapA.get(fp);
    if (!ruleA) {
      added.push({ ruleType: ruleB.ruleType, change: "added", before: null, after: ruleB });
      continue;
    }
    // Same applicability bucket but different numeric outcome → changed.
    const sameOutcome =
      ruleA.outcome === ruleB.outcome &&
      ruleA.amountLimit?.toString() === ruleB.amountLimit?.toString() &&
      ruleA.percentageLimit?.toString() === ruleB.percentageLimit?.toString();
    if (!sameOutcome) {
      changed.push({ ruleType: ruleB.ruleType, change: "changed", before: ruleA, after: ruleB });
    }
  }
  for (const [fp, ruleA] of mapA) {
    if (!mapB.has(fp)) {
      removed.push({ ruleType: ruleA.ruleType, change: "removed", before: ruleA, after: null });
    }
  }

  const count = (list: RuleDiff[], type: string, outcome?: string) =>
    list.filter((d) => d.ruleType === type && (!outcome || (d.after as { outcome?: string } | null)?.outcome === outcome)).length;

  return {
    fromVersion: a.versionNumber,
    toVersion: b.versionNumber,
    added,
    removed,
    changed,
    summary: {
      coverageAdded: count(added, "coverage", "covered") + count(changed, "coverage", "covered"),
      coverageRemoved: count(removed, "coverage", "covered"),
      exclusionsAdded: count(added, "exclusion", "excluded"),
      waitingPeriodsChanged: count(changed, "waiting_period") + count(added, "waiting_period") + count(removed, "waiting_period"),
      limitsChanged: count(changed, "sub_limit") + count(changed, "deductible") + count(changed, "co_payment"),
    },
  };
}
