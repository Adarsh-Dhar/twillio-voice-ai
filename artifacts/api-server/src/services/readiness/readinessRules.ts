/**
 * Readiness requirement definitions. Each requirement declares how it is
 * evaluated against a ClaimSnapshot — evaluation is always deterministic.
 */

export type CheckStatus = "passed" | "failed" | "warning" | "needs_review" | "not_applicable";
export type CheckSeverity = "blocker" | "warning" | "info";
export type CheckCategory =
  | "policy_eligibility"
  | "documentation"
  | "claim_information"
  | "consistency"
  | "submission_requirements";

export interface RequirementDef {
  code: string;
  title: string;
  category: CheckCategory;
  severity: CheckSeverity;
  description: string;
  responsibleRole?: string; // policyholder | hospital | insurer | tpa
  recommendedAction?: string;
}

export interface ClaimSnapshot {
  claim: {
    id: string;
    claimNumber: string | null;
    claimType: string | null;
    claimAmount: string | null;
    settlementAmount: string | null;
    status: string;
    policyNumber: string | null;
    policyId: string | null;
  };
  policy: {
    id: string;
    status: string;
    policyNumber: string | null;
    effectiveFrom: Date | null;
    effectiveTo: Date | null;
    sumInsured: string | null;
    currency: string;
    insurerName: string | null;
  } | null;
  files: { id: string; filename: string; documentType: string | null; processingStatus: string }[];
  evidence: { id: string; code: string; title: string; status: string; responsiblePartyId: string | null; sourceFileId?: string | null }[];
  facts: {
    factKey: string;
    normalizedValue: string | null;
    verificationStatus?: string | null;
    currency?: string | null;
    fileId?: string | null;
    sourcePage?: number | null;
    sourceQuote?: string | null;
  }[];
  parties: { id: string; role: string; name: string }[];
  disputes: { id: string; status: string }[];
}

export interface CheckResult {
  ruleCode: string;
  category: CheckCategory;
  status: CheckStatus;
  severity: CheckSeverity;
  description: string;
  sourceReferences?: Record<string, unknown>[];
  recommendedAction?: string;
}

const has = (snap: ClaimSnapshot, needle: RegExp) =>
  snap.facts.some((f) => needle.test(`${f.factKey} ${f.normalizedValue ?? ""}`.toLowerCase()));

export const fileTypes = (snap: ClaimSnapshot) => new Set(snap.files.map((f) => (f.documentType ?? "").toLowerCase()));

// ---------------------------------------------------------------------------
// Built-in requirements (generic fallback template)
// ---------------------------------------------------------------------------

export const GENERIC_REQUIREMENTS: RequirementDef[] = [
  {
    code: "policy_linked",
    title: "Policy linked to claim",
    category: "policy_eligibility",
    severity: "blocker",
    description: "The claim must be associated with an insurance policy record.",
    recommendedAction: "Link the policy or confirm the policy number.",
  },
  {
    code: "policy_active",
    title: "Policy is active",
    category: "policy_eligibility",
    severity: "blocker",
    description: "The linked policy status must be active (not lapsed/expired).",
    recommendedAction: "Confirm policy status with the insurer or renew the policy.",
  },
  {
    code: "policy_covers_claim_date",
    title: "Policy period covers claim",
    category: "policy_eligibility",
    severity: "blocker",
    description: "The claim/treatment date must fall within the policy effective period when dates are known.",
    recommendedAction: "Verify treatment dates against the policy period.",
  },
  {
    code: "policy_number_present",
    title: "Policy number recorded",
    category: "claim_information",
    severity: "blocker",
    description: "A policy number is needed for insurer submission.",
    recommendedAction: "Add the policy number to the claim.",
  },
  {
    code: "claim_amount_present",
    title: "Claim amount recorded",
    category: "claim_information",
    severity: "warning",
    description: "The claimed amount should be recorded for settlement comparison.",
    recommendedAction: "Enter the claimed amount from the hospital bill.",
  },
  {
    code: "claim_type_set",
    title: "Claim type identified",
    category: "claim_information",
    severity: "warning",
    description: "Cashless vs reimbursement determines the submission path.",
    recommendedAction: "Set the claim type (cashless or reimbursement).",
  },
  {
    code: "documents_uploaded",
    title: "Supporting documents uploaded",
    category: "documentation",
    severity: "blocker",
    description: "At least one claim document (bill, discharge summary, etc.) must be uploaded.",
    recommendedAction: "Upload the hospital bill and discharge summary.",
  },
  {
    code: "evidence_requirements_met",
    title: "Evidence requirements satisfied",
    category: "documentation",
    severity: "warning",
    description: "No evidence requirement should remain missing or rejected.",
    recommendedAction: "Resolve outstanding evidence requirements.",
  },
  {
    code: "hospital_bill_present",
    title: "Hospital bill on file",
    category: "documentation",
    severity: "warning",
    description: "Itemized hospital charges are needed for settlement review.",
    responsibleRole: "hospital",
    recommendedAction: "Request the itemized hospital bill.",
  },
  {
    code: "discharge_summary_present",
    title: "Discharge summary on file",
    category: "documentation",
    severity: "warning",
    description: "Discharge summary supports medical necessity.",
    responsibleRole: "hospital",
    recommendedAction: "Request the discharge summary.",
  },
  {
    code: "facts_extracted",
    title: "Claim facts extracted",
    category: "documentation",
    severity: "info",
    description: "Structured facts extracted from documents enable automated checks.",
    recommendedAction: "Run document analysis if facts are missing.",
  },
  {
    code: "amounts_consistent",
    title: "Claimed amount consistent",
    category: "consistency",
    severity: "warning",
    description: "Claim amount, bill totals and settlement figures should not conflict.",
    recommendedAction: "Reconcile differing amounts across documents.",
  },
  {
    code: "deadlines_identified",
    title: "Submission deadlines identified",
    category: "submission_requirements",
    severity: "info",
    description: "Filing deadlines from policy/insurer should be known.",
    recommendedAction: "Confirm the intimation/submission deadline with the insurer.",
  },
];

export const REIMBURSEMENT_EXTRA: RequirementDef[] = [
  {
    code: "payment_proof_expected",
    title: "Payment proof will be required",
    category: "submission_requirements",
    severity: "info",
    description: "Reimbursement claims require proof of payment to the hospital.",
    recommendedAction: "Keep hospital payment receipts ready for submission.",
  },
];

export const CASHLESS_EXTRA: RequirementDef[] = [
  {
    code: "preauth_status",
    title: "Pre-authorization status",
    category: "submission_requirements",
    severity: "warning",
    description: "Cashless claims depend on insurer pre-authorization or cashless approval.",
    recommendedAction: "Confirm pre-authorization status with the insurer/TPA.",
  },
];

/** Pick the built-in requirement set for a claim type. */
export function requirementsForClaimType(claimType: string | null): RequirementDef[] {
  const base = [...GENERIC_REQUIREMENTS];
  if (claimType === "reimbursement") base.push(...REIMBURSEMENT_EXTRA);
  if (claimType === "cashless") base.push(...CASHLESS_EXTRA);
  return base;
}
