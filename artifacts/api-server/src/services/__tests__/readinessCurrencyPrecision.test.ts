import { describe, expect, it } from "vitest";
import { evaluateRequirement } from "../readiness/readinessEvaluator";
import { GENERIC_REQUIREMENTS, type ClaimSnapshot } from "../readiness/readinessRules";
import { parseCurrency } from "../documents/factExtractor";

const req = GENERIC_REQUIREMENTS.find((r) => r.code === "amounts_consistent")!;

function snap(claimAmount: string | null, currency: string | null, factValue: string, factCurrency?: string | null): ClaimSnapshot {
  return {
    claim: {
      id: "c1", claimNumber: null, claimType: "reimbursement",
      claimAmount, settlementAmount: null, status: "draft",
      policyNumber: null, policyId: "p1",
    },
    policy: {
      id: "p1", status: "active", policyNumber: "POL1",
      effectiveFrom: null, effectiveTo: null, sumInsured: null,
      currency: currency ?? "INR", insurerName: null,
    },
    files: [],
    evidence: [],
    facts: [{
      factKey: "hospital_bill_total",
      normalizedValue: factValue,
      verificationStatus: "verified",
      currency: factCurrency === undefined ? currency : factCurrency,
    }],
    parties: [],
    disputes: [],
  };
}

describe("currency-aware money precision", () => {
  it("INR uses two decimal places", () => {
    const res = evaluateRequirement(req, snap("1000.00", "INR", "1000.00"));
    expect(res.status).toBe("passed");
    expect(res.sourceReferences?.[0]).toMatchObject({ amount: "1000.00", currency: "INR" });
  });

  it("USD uses two decimal places", () => {
    const res = evaluateRequirement(req, snap("250.50", "USD", "250.50"));
    expect(res.status).toBe("passed");
    expect(res.sourceReferences?.[0]).toMatchObject({ amount: "250.50", currency: "USD" });
  });

  it("JPY uses zero decimal places", () => {
    const res = evaluateRequirement(req, snap("1000", "JPY", "1000"));
    expect(res.status).toBe("passed");
    expect(res.sourceReferences?.[0]).toMatchObject({ amount: "1000", currency: "JPY" });
  });

  it("KWD uses three decimal places", () => {
    const res = evaluateRequirement(req, snap("1.234", "KWD", "1.234"));
    expect(res.status).toBe("passed");
    expect(res.sourceReferences?.[0]).toMatchObject({ amount: "1.234", currency: "KWD" });
  });

  it("excess precision is rejected, not silently rounded (INR 3 decimals)", () => {
    const res = evaluateRequirement(req, snap("10.005", "INR", "10.005"));
    expect(res.status).toBe("needs_review");
  });

  it("excess precision is rejected for JPY (any decimals)", () => {
    const res = evaluateRequirement(req, snap("1000.5", "JPY", "1000.5"));
    expect(res.status).toBe("needs_review");
  });

  it("an invalid currency code is rejected", () => {
    expect(parseCurrency("AAA")).toBeNull();
    const res = evaluateRequirement(req, snap("100", "AAA", "100"));
    expect(res.status).toBe("needs_review");
  });

  it("a fact with missing currency stays needs_review", () => {
    const res = evaluateRequirement(req, snap("100.00", "INR", "100.00", null));
    expect(res.status).toBe("needs_review");
  });

  it("mismatched currencies stay needs_review", () => {
    const res = evaluateRequirement(req, snap("100.00", "INR", "100.00", "USD"));
    expect(res.status).toBe("needs_review");
  });

  it("Decimal arithmetic reconciles correctly within tolerance", () => {
    // 100.10 vs 100.10 — exact Decimal match, not float comparison.
    const res = evaluateRequirement(req, snap("100.10", "USD", "100.10"));
    expect(res.status).toBe("passed");
  });

  it("the two-percent reconciliation threshold is preserved", () => {
    // Within 2% → passed.
    const within = evaluateRequirement(req, snap("100.00", "INR", "101.00"));
    expect(within.status).toBe("passed");
    // Beyond 2% → needs_review.
    const beyond = evaluateRequirement(req, snap("100.00", "INR", "103.00"));
    expect(beyond.status).toBe("needs_review");
  });
});
