import { describe, expect, it } from "vitest";
import { evaluateRequirement } from "../readiness/readinessEvaluator";
import { GENERIC_REQUIREMENTS, type ClaimSnapshot, type RequirementDef } from "../readiness/readinessRules";

function amountsReq(): RequirementDef {
  const r = GENERIC_REQUIREMENTS.find((x) => x.code === "amounts_consistent");
  if (!r) throw new Error("missing amounts_consistent");
  return r;
}

function snap(overrides: {
  claimAmount?: string | null;
  policyCurrency?: string | null;
  facts?: ClaimSnapshot["facts"];
}): ClaimSnapshot {
  return {
    claim: {
      id: "c1", claimNumber: "CLM-1", claimType: "reimbursement",
      claimAmount: overrides.claimAmount === undefined ? "50000" : overrides.claimAmount,
      settlementAmount: null, status: "review",
      policyNumber: "POL-1", policyId: "p1",
    },
    policy: {
      id: "p1", status: "active", policyNumber: "POL-1",
      effectiveFrom: new Date("2025-01-01"), effectiveTo: new Date("2026-12-31"),
      sumInsured: "500000",
      currency: overrides.policyCurrency === undefined ? "INR" : (overrides.policyCurrency ?? ""),
      insurerName: "Insurer",
    },
    files: [], evidence: [], parties: [], disputes: [],
    facts: overrides.facts ?? [],
  };
}

const fact = (factKey: string, normalizedValue: string | null, currency: string | null, verificationStatus = "verified") =>
  ({ factKey, normalizedValue, currency, verificationStatus });

describe("readiness currency-safe reconciliation", () => {
  it("INR claim and INR bill total are comparable", () => {
    const r = evaluateRequirement(amountsReq(), snap({
      facts: [fact("hospital_bill_total", "50000", "INR")],
    }));
    expect(r.status).toBe("passed");
  });

  it("INR claim with a USD bill total needs review — currencies differ", () => {
    const r = evaluateRequirement(amountsReq(), snap({
      facts: [fact("hospital_bill_total", "50000", "USD")],
    }));
    expect(r.status).toBe("needs_review");
    expect(r.description).toMatch(/currenc/i);
  });

  it("missing fact currency needs review", () => {
    const r = evaluateRequirement(amountsReq(), snap({
      facts: [fact("hospital_bill_total", "50000", null)],
    }));
    expect(r.status).toBe("needs_review");
  });

  it("no linked policy currency refuses an authoritative comparison", () => {
    const s = snap({ facts: [fact("hospital_bill_total", "50000", "INR")] });
    s.policy = null;
    const r = evaluateRequirement(amountsReq(), s);
    expect(r.status).toBe("needs_review");
    expect(r.description).toMatch(/policy currency/i);
  });

  it("invalid numeric strings need review", () => {
    const r = evaluateRequirement(amountsReq(), snap({
      facts: [fact("hospital_bill_total", "Rs. 1,25,000", "INR")],
    }));
    expect(r.status).toBe("needs_review");
  });

  it("decimal amounts near rounding tolerance reconcile correctly", () => {
    const r = evaluateRequirement(amountsReq(), snap({
      claimAmount: "50000.00",
      facts: [fact("hospital_bill_total", "50000.50", "INR")],
    }));
    // |50000.50 - 50000.00| = 0.50 <= 2% of 50000 (1000) → passed
    expect(r.status).toBe("passed");
    const precise = evaluateRequirement(amountsReq(), snap({
      claimAmount: "100.00",
      facts: [fact("hospital_bill_total", "100.01", "INR")],
    }));
    // 0.01 <= 2.00 tolerance → passed; Decimal keeps exact comparison
    expect(precise.status).toBe("passed");
  });

  it("a divergent verified total needs review, not a pass", () => {
    const r = evaluateRequirement(amountsReq(), snap({
      facts: [fact("claim_total", "99999.99", "INR")],
    }));
    expect(r.status).toBe("needs_review");
  });
});
