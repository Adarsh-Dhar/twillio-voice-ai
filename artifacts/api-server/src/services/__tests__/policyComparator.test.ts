import { describe, expect, it, vi, beforeEach } from "vitest";

const { policyVersion } = vi.hoisted(() => ({
  policyVersion: { findUnique: vi.fn() },
}));

vi.mock("@workspace/db-prisma", () => ({ prisma: { policyVersion } }));

import { comparePolicyVersions } from "../policies/policyComparator";

function rule(overrides: Record<string, unknown>) {
  return {
    id: Math.random().toString(36).slice(2),
    ruleType: "coverage", outcome: "covered", applicability: null,
    amountLimit: null, percentageLimit: null, ...overrides,
  };
}

describe("policy version comparison", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns null for missing versions or different policies", async () => {
    policyVersion.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "v2", policyId: "pol-1", versionNumber: 2, coverageRules: [] });
    expect(await comparePolicyVersions("v1", "v2")).toBeNull();

    policyVersion.findUnique
      .mockResolvedValueOnce({ id: "v1", policyId: "pol-1", versionNumber: 1, coverageRules: [] })
      .mockResolvedValueOnce({ id: "v2", policyId: "pol-OTHER", versionNumber: 2, coverageRules: [] });
    expect(await comparePolicyVersions("v1", "v2")).toBeNull();
  });

  it("detects added, removed and changed rules deterministically", async () => {
    const shared = rule({ ruleType: "coverage", applicability: "Hospitalization expenses", amountLimit: "500000" });
    const removedRule = rule({ ruleType: "exclusion", applicability: "Cosmetic surgery", outcome: "excluded" });
    const changedBefore = rule({ ruleType: "sub_limit", applicability: "Room rent", amountLimit: "5000" });
    const changedAfter = rule({ ruleType: "sub_limit", applicability: "Room rent", amountLimit: "4000" });
    const addedRule = rule({ ruleType: "coverage", applicability: "Daycare procedures", outcome: "covered" });

    policyVersion.findUnique
      .mockResolvedValueOnce({ id: "v1", policyId: "pol-1", versionNumber: 1, coverageRules: [shared, removedRule, changedBefore] })
      .mockResolvedValueOnce({ id: "v2", policyId: "pol-1", versionNumber: 2, coverageRules: [shared, changedAfter, addedRule] });

    const cmp = await comparePolicyVersions("v1", "v2");
    expect(cmp).not.toBeNull();
    expect(cmp!.fromVersion).toBe(1);
    expect(cmp!.toVersion).toBe(2);
    expect(cmp!.added.map((d) => d.ruleType)).toEqual(expect.arrayContaining(["coverage", "sub_limit"]));
    expect(cmp!.removed.map((d) => d.ruleType)).toEqual(expect.arrayContaining(["exclusion", "sub_limit"]));
    // The sub_limit amount changed → old rule removed, new rule added.
    const removedLimit = cmp!.removed.find((d) => d.ruleType === "sub_limit");
    const addedLimit = cmp!.added.find((d) => d.ruleType === "sub_limit");
    expect((removedLimit!.before as any).amountLimit?.toString()).toBe("5000");
    expect((addedLimit!.after as any).amountLimit?.toString()).toBe("4000");
    expect(cmp!.summary.exclusionsAdded).toBe(0); // removal, not addition
  });

  it("identical rule sets produce an empty diff", async () => {
    const r = rule({ ruleType: "coverage", applicability: "ICU charges" });
    policyVersion.findUnique
      .mockResolvedValueOnce({ id: "v1", policyId: "pol-1", versionNumber: 1, coverageRules: [r] })
      .mockResolvedValueOnce({ id: "v2", policyId: "pol-1", versionNumber: 2, coverageRules: [{ ...r }] });
    const cmp = await comparePolicyVersions("v1", "v2");
    expect(cmp!.added).toHaveLength(0);
    expect(cmp!.removed).toHaveLength(0);
    expect(cmp!.changed).toHaveLength(0);
  });
});
