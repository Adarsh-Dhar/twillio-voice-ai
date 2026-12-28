import { describe, expect, it } from "vitest";
import { evaluateRequirement } from "../readiness/readinessEvaluator";
import { GENERIC_REQUIREMENTS, type ClaimSnapshot } from "../readiness/readinessRules";
import { classifyDocument } from "../documents/documentClassifier";

const billReq = GENERIC_REQUIREMENTS.find((r) => r.code === "hospital_bill_present")!;
const dischargeReq = GENERIC_REQUIREMENTS.find((r) => r.code === "discharge_summary_present")!;

function snap(overrides: Partial<ClaimSnapshot> = {}): ClaimSnapshot {
  return {
    claim: {
      id: "c1", claimNumber: null, claimType: "reimbursement",
      claimAmount: null, settlementAmount: null, status: "draft",
      policyNumber: null, policyId: null,
    },
    policy: null,
    files: [],
    evidence: [],
    facts: [],
    parties: [],
    disputes: [],
    ...overrides,
  };
}

const completedFile = { id: "f1", filename: "doc.pdf", documentType: null, processingStatus: "completed" };

describe("readiness document verification", () => {
  it("filename hospital_bill.pdf alone never passes", () => {
    const res = evaluateRequirement(billReq, snap({
      files: [{ id: "f1", filename: "hospital_bill.pdf", documentType: null, processingStatus: "completed" }],
    }));
    expect(res.status).toBe("needs_review");
  });

  it("heuristic documentType 'bill' on a generic filename never passes", () => {
    const res = evaluateRequirement(billReq, snap({
      files: [{ id: "f1", filename: "scan001.pdf", documentType: "bill", processingStatus: "completed" }],
    }));
    expect(res.status).toBe("needs_review");
  });

  it("the real classifier returns 'bill' for hospital_bill.pdf — still not sufficient", () => {
    expect(classifyDocument("hospital_bill.pdf", "application/pdf")).toBe("bill");
    const res = evaluateRequirement(billReq, snap({
      files: [{
        id: "f1", filename: "hospital_bill.pdf",
        documentType: classifyDocument("hospital_bill.pdf", "application/pdf"),
        processingStatus: "completed",
      }],
    }));
    expect(res.status).toBe("needs_review");
  });

  it("an extracted but unverified hospital bill fact stays needs_review", () => {
    const res = evaluateRequirement(billReq, snap({
      files: [completedFile],
      facts: [{
        factKey: "hospital_bill_total", normalizedValue: "50000",
        verificationStatus: "unverified", currency: "INR",
        fileId: "f1", sourcePage: 1, sourceQuote: "Total: 50000",
      }],
    }));
    expect(res.status).toBe("needs_review");
  });

  it("a partially processed bill stays needs_review even when verified", () => {
    const res = evaluateRequirement(billReq, snap({
      files: [{ ...completedFile, processingStatus: "partial" }],
      evidence: [{
        id: "e1", code: "hospital_bill", title: "Hospital bill",
        status: "verified", responsiblePartyId: null, sourceFileId: "f1",
      }],
    }));
    expect(res.status).toBe("needs_review");
  });

  it("a failed extraction stays needs_review", () => {
    const res = evaluateRequirement(billReq, snap({
      files: [{ ...completedFile, processingStatus: "failed" }],
      evidence: [{
        id: "e1", code: "hospital_bill", title: "Hospital bill",
        status: "verified", responsiblePartyId: null, sourceFileId: "f1",
      }],
    }));
    expect(res.status).toBe("needs_review");
  });

  it("verified bill evidence linked to a completed file passes", () => {
    const res = evaluateRequirement(billReq, snap({
      files: [completedFile],
      evidence: [{
        id: "e1", code: "hospital_bill", title: "Itemized hospital bill",
        status: "verified", responsiblePartyId: null, sourceFileId: "f1",
      }],
    }));
    expect(res.status).toBe("passed");
  });

  it("verified bill fact with source quote and page passes", () => {
    const res = evaluateRequirement(billReq, snap({
      files: [completedFile],
      facts: [{
        factKey: "hospital_bill_total", normalizedValue: "50000",
        verificationStatus: "verified", currency: "INR",
        fileId: "f1", sourcePage: 2, sourceQuote: "Grand Total Rs 50,000",
      }],
    }));
    expect(res.status).toBe("passed");
  });

  it("verified evidence pointing at a DIFFERENT claim's file cannot pass", () => {
    const res = evaluateRequirement(billReq, snap({
      files: [completedFile],
      evidence: [{
        id: "e1", code: "hospital_bill", title: "Hospital bill",
        status: "verified", responsiblePartyId: null, sourceFileId: "other-file",
      }],
    }));
    expect(res.status).toBe("needs_review");
  });

  it("discharge summary identified by filename alone stays needs_review", () => {
    const res = evaluateRequirement(dischargeReq, snap({
      files: [{ id: "f1", filename: "discharge_summary.pdf", documentType: "discharge_summary", processingStatus: "completed" }],
    }));
    expect(res.status).toBe("needs_review");
  });

  it("verified discharge summary evidence with valid source passes", () => {
    const res = evaluateRequirement(dischargeReq, snap({
      files: [completedFile],
      evidence: [{
        id: "e1", code: "discharge_summary", title: "Discharge summary",
        status: "verified", responsiblePartyId: null, sourceFileId: "f1",
      }],
    }));
    expect(res.status).toBe("passed");
  });

  it("a verified diagnosis fact from a progress note does NOT prove a discharge summary", () => {
    const res = evaluateRequirement(dischargeReq, snap({
      files: [completedFile],
      facts: [{
        factKey: "primary_diagnosis", normalizedValue: "Appendicitis",
        verificationStatus: "verified", currency: null,
        fileId: "f1", sourcePage: 1, sourceQuote: "Diagnosis: acute appendicitis",
      }],
    }));
    expect(res.status).toBe("needs_review");
  });

  it("a verified admission-date fact does NOT prove a discharge summary", () => {
    const res = evaluateRequirement(dischargeReq, snap({
      files: [completedFile],
      facts: [{
        factKey: "admission_date", normalizedValue: "2026-01-10",
        verificationStatus: "verified", currency: null,
        fileId: "f1", sourcePage: 1, sourceQuote: "Admitted on 10 Jan 2026",
      }],
    }));
    expect(res.status).toBe("needs_review");
  });

  it("a verified discharge fact without a linked file stays needs_review", () => {
    const res = evaluateRequirement(dischargeReq, snap({
      files: [completedFile],
      facts: [{
        factKey: "discharge_summary", normalizedValue: null,
        verificationStatus: "verified", currency: null,
        fileId: "missing-file", sourcePage: 1, sourceQuote: "Discharged in stable condition",
      }],
    }));
    expect(res.status).toBe("needs_review");
  });

  it("a verified discharge fact on an incompletely processed file stays needs_review", () => {
    const res = evaluateRequirement(dischargeReq, snap({
      files: [{ ...completedFile, processingStatus: "partial" }],
      facts: [{
        factKey: "discharge_date", normalizedValue: "2026-01-12",
        verificationStatus: "verified", currency: null,
        fileId: "f1", sourcePage: 2, sourceQuote: "Discharged on 12 Jan 2026",
      }],
    }));
    expect(res.status).toBe("needs_review");
  });

  it("a correctly verified discharge summary fact passes", () => {
    const res = evaluateRequirement(dischargeReq, snap({
      files: [completedFile],
      facts: [{
        factKey: "discharge_summary", normalizedValue: null,
        verificationStatus: "verified", currency: null,
        fileId: "f1", sourcePage: 1, sourceQuote: "Discharge summary: stable condition",
      }],
    }));
    expect(res.status).toBe("passed");
  });
});
