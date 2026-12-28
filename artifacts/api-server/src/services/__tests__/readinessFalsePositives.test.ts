import { describe, expect, it } from "vitest";
import { evaluateRequirement } from "../readiness/readinessEvaluator";
import {
  GENERIC_REQUIREMENTS,
  type ClaimSnapshot,
  type RequirementDef,
} from "../readiness/readinessRules";

function req(code: string): RequirementDef {
  const found = GENERIC_REQUIREMENTS.find((r) => r.code === code);
  if (!found) throw new Error(`unknown requirement ${code}`);
  return found;
}

function snap(overrides: {
  claim?: Partial<ClaimSnapshot["claim"]>;
  policy?: ClaimSnapshot["policy"];
  files?: ClaimSnapshot["files"];
  evidence?: ClaimSnapshot["evidence"];
  facts?: ClaimSnapshot["facts"];
} = {}): ClaimSnapshot {
  return {
    claim: {
      id: "c1", claimNumber: "CLM-1", claimType: "reimbursement",
      claimAmount: "50000", settlementAmount: null, status: "review",
      policyNumber: "POL-1", policyId: "p1",
      ...overrides.claim,
    },
    policy: overrides.policy === undefined
      ? { id: "p1", status: "active", policyNumber: "POL-1", effectiveFrom: new Date("2025-01-01"), effectiveTo: new Date("2026-12-31"), sumInsured: "500000", currency: "INR", insurerName: "Insurer" }
      : overrides.policy,
    files: overrides.files ?? [],
    evidence: overrides.evidence ?? [],
    facts: overrides.facts ?? [],
    parties: [],
    disputes: [],
  };
}

describe("readiness false positives", () => {
  it("an empty evidence checklist is needs_review, never passed", () => {
    const r = evaluateRequirement(req("evidence_requirements_met"), snap({ evidence: [] }));
    expect(r.status).toBe("needs_review");
    expect(r.description).toMatch(/No evidence requirements/);
  });

  it("all evidence verified passes", () => {
    const r = evaluateRequirement(req("evidence_requirements_met"), snap({
      evidence: [
        { id: "e1", code: "a", title: "A", status: "verified", responsiblePartyId: null },
        { id: "e2", code: "b", title: "B", status: "not_applicable", responsiblePartyId: null },
      ],
    }));
    expect(r.status).toBe("passed");
  });

  it("all evidence uploaded but unverified stays needs_review", () => {
    const r = evaluateRequirement(req("evidence_requirements_met"), snap({
      evidence: [{ id: "e1", code: "a", title: "A", status: "uploaded", responsiblePartyId: null }],
    }));
    expect(r.status).toBe("needs_review");
  });

  it("one rejected requirement fails the check", () => {
    const r = evaluateRequirement(req("evidence_requirements_met"), snap({
      evidence: [
        { id: "e1", code: "a", title: "A", status: "verified", responsiblePartyId: null },
        { id: "e2", code: "b", title: "B", status: "rejected", responsiblePartyId: null },
      ],
    }));
    expect(r.status).toBe("failed");
  });

  it("a matching line item cannot produce a false amounts pass", () => {
    // A verified room-rent line item equal to the claim total must NOT pass —
    // only canonical document totals count.
    const r = evaluateRequirement(req("amounts_consistent"), snap({
      claim: { claimAmount: "50000" },
      facts: [
        { factKey: "room_rent_per_day", normalizedValue: "50000", verificationStatus: "verified", currency: "INR" },
        { factKey: "hospital_bill_total", normalizedValue: "48000", verificationStatus: "verified", currency: "INR" },
      ],
    }));
    expect(r.status).not.toBe("passed");
    expect(r.status).toBe("needs_review");
  });
});
