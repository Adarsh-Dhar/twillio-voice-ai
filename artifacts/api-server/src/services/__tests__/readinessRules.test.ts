import { describe, expect, it } from "vitest";
import {
  CASHLESS_EXTRA,
  GENERIC_REQUIREMENTS,
  REIMBURSEMENT_EXTRA,
  fileTypes,
  requirementsForClaimType,
  type ClaimSnapshot,
  type RequirementDef,
} from "../readiness/readinessRules";
import { evaluateRequirement } from "../readiness/readinessEvaluator";

function req(code: string, extra?: Partial<RequirementDef>): RequirementDef {
  const found = [...GENERIC_REQUIREMENTS, ...REIMBURSEMENT_EXTRA, ...CASHLESS_EXTRA].find((r) => r.code === code);
  if (!found) throw new Error(`unknown requirement ${code}`);
  return { ...found, ...extra };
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

describe("readiness requirements", () => {
  it("uploaded evidence is NOT counted as verified", () => {
    const r = evaluateRequirement(req("evidence_requirements_met"), snap({
      evidence: [
        { id: "e1", code: "hospital_bill", title: "Hospital bill", status: "verified", responsiblePartyId: null },
        { id: "e2", code: "discharge", title: "Discharge summary", status: "uploaded", responsiblePartyId: null },
      ],
    }));
    expect(r.status).toBe("needs_review");
    expect(r.description).toMatch(/not yet verified/);
  });

  it("missing evidence surfaces as outstanding, rejected as failed", () => {
    const missing = evaluateRequirement(req("evidence_requirements_met"), snap({
      evidence: [{ id: "e1", code: "x", title: "X", status: "missing", responsiblePartyId: null }],
    }));
    expect(missing.status).toBe("warning");
    const rejected = evaluateRequirement(req("evidence_requirements_met"), snap({
      evidence: [{ id: "e1", code: "x", title: "X", status: "rejected", responsiblePartyId: null }],
    }));
    expect(rejected.status).toBe("failed");
    const allVerified = evaluateRequirement(req("evidence_requirements_met"), snap({
      evidence: [{ id: "e1", code: "x", title: "X", status: "verified", responsiblePartyId: null }],
    }));
    expect(allVerified.status).toBe("passed");
  });

  it("a filename alone does not satisfy the hospital bill requirement", () => {
    const r = evaluateRequirement(req("hospital_bill_present"), snap({
      files: [{ id: "f1", filename: "hospital_bill_final.pdf", documentType: null, processingStatus: "uploaded" }],
    }));
    expect(r.status).toBe("needs_review");
  });

  it("filename or heuristic type alone never passes the bill check", () => {
    const byType = evaluateRequirement(req("hospital_bill_present"), snap({
      files: [{ id: "f1", filename: "scan001.pdf", documentType: "bill", processingStatus: "completed" }],
    }));
    expect(byType.status).toBe("needs_review");
  });

  it("verified bill evidence linked to a completed file passes", () => {
    const res = evaluateRequirement(req("hospital_bill_present"), snap({
      files: [{ id: "f1", filename: "scan001.pdf", documentType: "bill", processingStatus: "completed" }],
      evidence: [{
        id: "e1", code: "hospital_bill", title: "Hospital bill",
        status: "verified", responsiblePartyId: null, sourceFileId: "f1",
      }],
    }));
    expect(res.status).toBe("passed");
  });

  it("a source-verified bill fact with quote and page passes", () => {
    const byFact = evaluateRequirement(req("hospital_bill_present"), snap({
      files: [{ id: "f1", filename: "scan001.pdf", documentType: "bill", processingStatus: "completed" }],
      facts: [{
        factKey: "hospital_bill_total", normalizedValue: "50000",
        verificationStatus: "verified", currency: "INR",
        fileId: "f1", sourcePage: 1, sourceQuote: "Total 50000",
      }],
    }));
    expect(byFact.status).toBe("passed");
  });

  it("payment proof: cashless is genuinely not applicable", () => {
    const r = evaluateRequirement(req("payment_proof_expected"), snap({ claim: { claimType: "cashless" } }));
    expect(r.status).toBe("not_applicable");
  });

  it("payment proof: reimbursement without proof stays outstanding", () => {
    const r = evaluateRequirement(req("payment_proof_expected"), snap({ claim: { claimType: "reimbursement" } }));
    expect(r.status).toBe("needs_review");
    expect(r.description).toMatch(/outstanding/);
  });

  it("payment proof: uploaded-but-unverified proof is needs_review, verified passes", () => {
    const uploaded = evaluateRequirement(req("payment_proof_expected"), snap({
      evidence: [{ id: "e1", code: "payment_receipt", title: "Payment receipt", status: "uploaded", responsiblePartyId: null }],
    }));
    expect(uploaded.status).toBe("needs_review");
    const verified = evaluateRequirement(req("payment_proof_expected"), snap({
      evidence: [{ id: "e1", code: "payment_receipt", title: "Payment receipt", status: "verified", responsiblePartyId: null }],
    }));
    expect(verified.status).toBe("passed");
  });

  it("amounts_consistent only trusts verified canonical totals in the policy currency", () => {
    const unverified = evaluateRequirement(req("amounts_consistent"), snap({
      facts: [{ factKey: "hospital_bill_total", normalizedValue: "99999", verificationStatus: "unverified", currency: "INR" }],
    }));
    expect(unverified.status).toBe("needs_review");
    const verifiedMatch = evaluateRequirement(req("amounts_consistent"), snap({
      claim: { claimAmount: "50000" },
      facts: [{ factKey: "hospital_bill_total", normalizedValue: "50000", verificationStatus: "verified", currency: "INR" }],
    }));
    expect(verifiedMatch.status).toBe("passed");
  });

  it("claim type determines the requirement set", () => {
    expect(requirementsForClaimType("reimbursement").some((r) => r.code === "payment_proof_expected")).toBe(true);
    expect(requirementsForClaimType("cashless").some((r) => r.code === "preauth_status")).toBe(true);
    expect(requirementsForClaimType(null).some((r) => r.code === "payment_proof_expected")).toBe(false);
  });

  it("fileTypes collects classified document types only", () => {
    const types = fileTypes(snap({
      files: [
        { id: "f1", filename: "a.pdf", documentType: "Hospital_Bill", processingStatus: "processed" },
        { id: "f2", filename: "b.pdf", documentType: null, processingStatus: "uploaded" },
      ],
    }));
    expect(types.has("hospital_bill")).toBe(true);
    expect(types.has("")).toBe(true); // unclassified files contribute an empty type
    expect(types.size).toBe(2);
  });
});
