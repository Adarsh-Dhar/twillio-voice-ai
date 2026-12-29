import Decimal from "decimal.js";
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
    policy: { effectiveFrom: new Date("2025-01-01"), effectiveTo: new Date("2026-12-31"), currency: "INR" },
    extractedFacts: facts,
  };
}

const VERSION = { id: "v1", versionNumber: 1, versionStatus: "current", effectiveFrom: null, effectiveTo: null, policyId: "pol-1" };

function fact(overrides: Record<string, unknown> = {}) {
  return {
    factKey: "diagnosis",
    value: "hospitalization expenses",
    normalizedValue: "hospitalization expenses",
    verificationStatus: "verified",
    fileId: "file-1",
    sourcePage: 1,
    sourceQuote: "verified source quote",
    ...overrides,
  };
}

function rule(overrides: Record<string, unknown> = {}) {
  return {
    id: "r1",
    ruleType: "coverage",
    outcome: "covered",
    applicability: "Hospitalization expenses",
    condition: null,
    amountLimit: null,
    percentageLimit: null,
    currency: "INR",
    verificationStatus: "verified",
    sourceReferences: [],
    clause: null,
    ...overrides,
  };
}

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

  it("an unverified exclusion cannot produce an excluded assessment", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([
      fact({ factKey: "diagnosis", normalizedValue: "cosmetic surgery", value: "cosmetic surgery" }),
    ]));
    coverageRule.findMany.mockResolvedValue([
      rule({
        id: "r1",
        ruleType: "exclusion",
        outcome: "excluded",
        applicability: "Cosmetic surgery",
        verificationStatus: "unverified",
      }),
    ]);

    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("requires_review");
    expect(res?.rulesEvaluated[0].detail).toMatch(/needs verification/i);
    expect(res?.assessment).toBe("requires_review");
  });

  it("an unverified coverage rule cannot produce a covered assessment", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([fact()]));
    coverageRule.findMany.mockResolvedValue([
      rule({ verificationStatus: "needs_review" }),
    ]);

    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("requires_review");
    expect(res?.assessment).toBe("requires_review");
  });

  it("an unverified diagnosis cannot establish a coverage match", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([
      fact({ verificationStatus: "unverified" }),
    ]));
    coverageRule.findMany.mockResolvedValue([rule()]);

    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("not_matched");
    expect(res?.assessment).toBe("requires_review");
  });

  it("claim metadata alone cannot establish a coverage match", async () => {
    claim.findUnique.mockResolvedValue({
      ...baseClaim([]),
      claimType: "hospitalization expenses",
      policyholder: "Hospitalization expenses",
    });
    coverageRule.findMany.mockResolvedValue([rule()]);

    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("not_matched");
    expect(res?.assessment).toBe("requires_review");
  });

  it("a verified diagnosis with a verified coverage rule can match", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([fact()]));
    coverageRule.findMany.mockResolvedValue([rule()]);

    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("matched");
    expect(res?.assessment).toBe("covered");
  });

  it("an unverified admission date cannot satisfy a waiting period", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([
      fact(),
      fact({
        factKey: "admission_date",
        value: "2026-06-01",
        normalizedValue: "2026-06-01",
        verificationStatus: "unverified",
      }),
    ]));
    coverageRule.findMany.mockResolvedValue([
      rule({
        id: "r1",
        ruleType: "waiting_period",
        outcome: "subject_to_waiting_period",
        applicability: "Initial waiting period",
        condition: { waitingPeriodDays: 30, appliesTo: "all" },
      }),
    ]);

    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("requires_review");
    expect(res?.assessment).toBe("requires_review");
  });

  it("an unverified financial amount cannot trigger an authoritative limit result", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([
      fact(),
      fact({
        factKey: "claim_total",
        value: "100000",
        normalizedValue: "100000",
        verificationStatus: "unverified",
      }),
    ]));
    coverageRule.findMany.mockResolvedValue([
      rule({
        id: "r1",
        ruleType: "deductible",
        outcome: "limit_applies",
        applicability: "Deductible",
        amountLimit: 50000,
      }),
    ]);

    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("requires_review");
    expect(res?.assessment).toBe("requires_review");
  });

  it("a verified sourced financial amount can trigger a limit result", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([
      fact(),
      fact({
        factKey: "claim_total",
        value: "100000",
        normalizedValue: "100000",
        currency: "INR",
      }),
    ]));
    coverageRule.findMany.mockResolvedValue([
      rule({
        id: "r1",
        ruleType: "deductible",
        outcome: "limit_applies",
        applicability: "Deductible",
        amountLimit: new Decimal("50000.00"),
      }),
    ]);

    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("limit_applies");
    expect(res?.rulesEvaluated[0].detail).toContain("INR");
  });

  it("a verified financial amount without source information cannot trigger a limit result", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([
      fact(),
      fact({
        factKey: "claim_total",
        value: "100000",
        normalizedValue: "100000",
        currency: "INR",
        sourcePage: null,
        sourceQuote: null,
      }),
    ]));
    coverageRule.findMany.mockResolvedValue([
      rule({
        id: "r1",
        ruleType: "deductible",
        outcome: "limit_applies",
        applicability: "Deductible",
        amountLimit: 50000,
      }),
    ]);

    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("requires_review");
  });

  it("an OCR-matched rule requires explicit verification rather than authoritative matching", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([fact()]));
    coverageRule.findMany.mockResolvedValue([
      rule({ verificationStatus: "ocr_matched" }),
    ]);

    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("requires_review");
    expect(res?.rulesEvaluated[0].detail).toMatch(/OCR|human verification/i);
    expect(res?.assessment).toBe("requires_review");
  });

  it("requires review when the claim and policy limit currencies differ", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([
      fact(),
      fact({
        factKey: "claim_total",
        value: "100000",
        normalizedValue: "100000",
        currency: "USD",
      }),
    ]));
    coverageRule.findMany.mockResolvedValue([
      rule({
        ruleType: "deductible",
        outcome: "limit_applies",
        applicability: "Deductible",
        amountLimit: 50000,
        currency: "INR",
      }),
    ]);

    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("requires_review");
    expect(res?.rulesEvaluated[0].detail).toMatch(/currency/i);
    expect(res?.assessment).toBe("requires_review");
  });

  it("requires review when the verified claim total has no currency despite a policy currency", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([
      fact(),
      fact({
        factKey: "claim_total",
        value: "100000",
        normalizedValue: "100000",
      }),
    ]));
    coverageRule.findMany.mockResolvedValue([
      rule({
        ruleType: "deductible",
        outcome: "limit_applies",
        applicability: "Deductible",
        amountLimit: 50000,
        currency: "INR",
      }),
    ]);

    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("requires_review");
    expect(res?.rulesEvaluated[0].detail).toMatch(/currency/i);
  });

  it("requires review when the policy limit has no currency", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([
      fact(),
      fact({
        factKey: "claim_total",
        value: "100000",
        normalizedValue: "100000",
        currency: "INR",
      }),
    ]));
    coverageRule.findMany.mockResolvedValue([
      rule({
        ruleType: "deductible",
        outcome: "limit_applies",
        applicability: "Deductible",
        amountLimit: 50000,
        currency: null,
      }),
    ]);

    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("requires_review");
    expect(res?.rulesEvaluated[0].detail).toMatch(/currency/i);
  });

  it("requires review when a monetary currency is not a supported ISO 4217 code", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([
      fact(),
      fact({
        factKey: "claim_total",
        value: "100000",
        normalizedValue: "100000",
        currency: "AAA",
      }),
    ]));
    coverageRule.findMany.mockResolvedValue([
      rule({
        ruleType: "deductible",
        outcome: "limit_applies",
        applicability: "Deductible",
        amountLimit: 50000,
        currency: "INR",
      }),
    ]);

    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("requires_review");
    expect(res?.rulesEvaluated[0].detail).toMatch(/currency/i);
  });

  it("evaluates a percentage limit with Decimal arithmetic", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([
      fact(),
      fact({
        factKey: "claim_total",
        value: "100000",
        normalizedValue: "100000",
        currency: "INR",
      }),
    ]));
    coverageRule.findMany.mockResolvedValue([
      rule({
        id: "r1",
        ruleType: "co_payment",
        outcome: "limit_applies",
        applicability: "Co-payment",
        percentageLimit: new Decimal("10.5"),
      }),
    ]);

    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("limit_applies");
    expect(res?.rulesEvaluated[0].detail).toContain("10.5%");
  });

  it("does not use the hospital bill total for an unlinked room-rent sub-limit", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([
      fact(),
      fact({
        factKey: "hospital_bill_total",
        value: "100000",
        normalizedValue: "100000",
        currency: "INR",
      }),
    ]));
    coverageRule.findMany.mockResolvedValue([
      rule({
        id: "r1",
        ruleType: "sub_limit",
        outcome: "limit_applies",
        applicability: "Room rent sub-limit",
        condition: { component: "room rent" },
        amountLimit: 50000,
        currency: "INR",
      }),
    ]);

    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("requires_review");
    expect(res?.rulesEvaluated[0].detail).toMatch(/amountFactKey|component amount/i);
  });

  it("evaluates a sub-limit against an explicitly linked component amount", async () => {
    claim.findUnique.mockResolvedValue(baseClaim([
      fact(),
      fact({
        factKey: "hospital_bill_total",
        value: "100000",
        normalizedValue: "100000",
        currency: "INR",
      }),
      fact({
        factKey: "room_rent_total",
        value: "60000",
        normalizedValue: "60000",
        currency: "INR",
      }),
    ]));
    coverageRule.findMany.mockResolvedValue([
      rule({
        id: "r1",
        ruleType: "sub_limit",
        outcome: "limit_applies",
        applicability: "Room rent sub-limit",
        condition: { amountFactKey: "room_rent_total" },
        amountLimit: 50000,
        currency: "INR",
      }),
    ]);

    const res = await evaluateClaimCoverage({ claimId: "c1" });
    expect(res?.rulesEvaluated[0].result).toBe("limit_applies");
    expect(res?.rulesEvaluated[0].detail).toContain("room_rent_total");
  });
});
