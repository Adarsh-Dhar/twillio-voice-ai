import { describe, expect, it, vi, beforeEach } from "vitest";

const { claim, policyVersion, coverageRule } = vi.hoisted(() => ({
  claim: { findUnique: vi.fn() },
  policyVersion: { findMany: vi.fn(), findUnique: vi.fn() },
  coverageRule: { findMany: vi.fn() },
}));

vi.mock("@workspace/db-prisma", () => ({
  prisma: { claim, policyVersion, coverageRule },
}));

import { evaluateClaimCoverage } from "../policies/coverageEvaluation";

function baseClaim(facts: any[] = []) {
  return {
    id: "c1", policyId: "pol-1", claimType: "reimbursement", claimAmount: "50000",
    policyholder: "Test Patient", status: "review",
    policy: { effectiveFrom: new Date("2025-01-01"), effectiveTo: new Date("2026-12-31") },
    extractedFacts: facts,
  };
}

const VERSION = { id: "v1", versionNumber: 1, versionStatus: "current", effectiveFrom: null, effectiveTo: null, policyId: "pol-1" };

describe("deterministic coverage evaluation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    policyVersion.findMany.mockResolvedValue([VERSION]);
    policyVersion.findUnique.mockResolvedValue(VERSION);
  });

  it("returns null when the claim has no linked policy", async () => {
    claim.findUnique.mockResolvedValue({ ...baseClaim(), policyId: null });
    expect(await evaluateClaimCoverage({ claimId: "c1" })).toBeNull();
  });

  it("reports unknown when no rules have been extracted", async () => {
    claim.findUnique.mockResolvedValue(baseClaim());
    coverageRule.findMany.mockResolvedValue([]);
    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.assessment).toBe("unknown");
    expect(res?.rulesEvaluated).toHaveLength(0);
  });

  it("a matching exclusion produces an excluded assessment", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([
      { factKey: "diagnosis", value: "cosmetic surgery", normalizedValue: "cosmetic surgery", verificationStatus: "verified" },
    ]));
    coverageRule.findMany.mockResolvedValue([
      { id: "r1", ruleType: "exclusion", outcome: "excluded", applicability: "Cosmetic surgery", condition: null, amountLimit: null, percentageLimit: null, currency: "INR", verificationStatus: "verified", sourceReferences: [], clause: null },
      { id: "r2", ruleType: "coverage", outcome: "covered", applicability: "Hospitalization expenses", condition: null, amountLimit: null, percentageLimit: null, currency: "INR", verificationStatus: "verified", sourceReferences: [], clause: null },
    ]);
    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.assessment).toBe("excluded");
    expect(res?.rulesEvaluated.find((r) => r.ruleId === "r1")?.result).toBe("excluded_hit");
  });

  it("waiting periods use real date arithmetic and flag pre-existing conditions for review", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([
      { factKey: "admission_date", value: "2025-06-01", normalizedValue: "2025-06-01", verificationStatus: "verified" },
      { factKey: "diagnosis", value: "diabetes", normalizedValue: "diabetes", verificationStatus: "verified" },
    ]));
    coverageRule.findMany.mockResolvedValue([
      { id: "r1", ruleType: "waiting_period", outcome: "subject_to_waiting_period", applicability: "Pre-existing disease waiting period", condition: { waitingPeriodDays: 365, appliesTo: "pre_existing" }, amountLimit: null, percentageLimit: null, currency: "INR", verificationStatus: "verified", sourceReferences: [], clause: null },
    ]);
    const res = await evaluateClaimCoverage({ claimId: "c1" });
    const evald = res?.rulesEvaluated[0];
    expect(evald?.result).toBe("requires_review");
    expect(evald?.detail).toMatch(/pre-existing/i);
    expect(res?.assessment).toBe("requires_review");
  });

  it("a satisfied waiting period matches", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([
      { factKey: "admission_date", value: "2026-06-01", normalizedValue: "2026-06-01", verificationStatus: "verified" },
    ]));
    coverageRule.findMany.mockResolvedValue([
      { id: "r1", ruleType: "waiting_period", outcome: "subject_to_waiting_period", applicability: "Initial waiting period", condition: { waitingPeriodDays: 30, appliesTo: "all" }, amountLimit: null, percentageLimit: null, currency: "INR", verificationStatus: "verified", sourceReferences: [], clause: null },
    ]);
    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("matched");
  });

  it("ambiguous rules needing dates produce requires_review rather than a guess", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([])); // no date facts
    coverageRule.findMany.mockResolvedValue([
      { id: "r1", ruleType: "waiting_period", outcome: "subject_to_waiting_period", applicability: "Waiting period", condition: { waitingPeriodDays: 90 }, amountLimit: null, percentageLimit: null, currency: "INR", verificationStatus: "verified", sourceReferences: [], clause: null },
    ]);
    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("requires_review");
  });
});
