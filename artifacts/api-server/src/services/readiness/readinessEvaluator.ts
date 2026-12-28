import {
  fileTypes,
  type ClaimSnapshot,
  type CheckResult,
  type RequirementDef,
} from "./readinessRules";

/**
 * Deterministic check evaluation. Every check inspects the ClaimSnapshot only —
 * no AI judgement, no guessing. Missing data yields needs_review or failed
 * depending on severity of the requirement.
 */

function ev(
  req: RequirementDef,
  status: CheckResult["status"],
  description: string,
  extra?: Partial<CheckResult>,
): CheckResult {
  return {
    ruleCode: req.code,
    category: req.category,
    status,
    severity: req.severity,
    description,
    recommendedAction: req.recommendedAction,
    ...extra,
  };
}

const EVIDENCE_DONE = new Set(["verified", "uploaded", "not_applicable"]);
const EVIDENCE_OUTSTANDING = new Set(["missing", "requested", "rejected"]);

export function evaluateRequirement(req: RequirementDef, snap: ClaimSnapshot): CheckResult {
  const { claim, policy, files, evidence, facts } = snap;

  switch (req.code) {
    case "policy_linked":
      return ev(req, claim.policyId ? "passed" : "failed",
        claim.policyId ? "Claim is linked to a policy." : "No policy is linked to this claim.");

    case "policy_active": {
      if (!policy) return ev(req, "not_applicable", "No policy linked — covered by policy_linked check.");
      const ok = policy.status === "active";
      return ev(req, ok ? "passed" : "failed",
        ok ? "Policy status is active." : `Policy status is "${policy.status}".`,
        ok ? {} : { sourceReferences: [{ policyId: policy.id, status: policy.status }] });
    }

    case "policy_covers_claim_date": {
      if (!policy) return ev(req, "not_applicable", "No policy linked — covered by policy_linked check.");
      if (!policy.effectiveFrom && !policy.effectiveTo) {
        return ev(req, "needs_review", "Policy effective dates are unknown; coverage of the claim date cannot be verified.");
      }
      const dateFact = facts.find((f) => /admission|treatment|service|discharge|date/i.test(f.factKey) && f.normalizedValue);
      const claimDate = dateFact ? new Date(dateFact.normalizedValue!) : null;
      if (!claimDate || Number.isNaN(claimDate.getTime())) {
        return ev(req, "needs_review", "No claim/treatment date found in extracted facts to compare against the policy period.");
      }
      const from = policy.effectiveFrom ? policy.effectiveFrom.getTime() : -Infinity;
      const to = policy.effectiveTo ? policy.effectiveTo.getTime() : Infinity;
      const t = claimDate.getTime();
      const inside = t >= from && t <= to;
      return ev(req, inside ? "passed" : "failed",
        inside
          ? `Claim date ${claimDate.toISOString().slice(0, 10)} falls within the policy period.`
          : `Claim date ${claimDate.toISOString().slice(0, 10)} is outside the policy period (${policy.effectiveFrom?.toISOString().slice(0, 10) ?? "?"} – ${policy.effectiveTo?.toISOString().slice(0, 10) ?? "?"}).`,
        { sourceReferences: [{ policyId: policy.id, claimDate: claimDate.toISOString() }] });
    }

    case "policy_number_present":
      return ev(req, claim.policyNumber || policy?.policyNumber ? "passed" : "failed",
        claim.policyNumber || policy?.policyNumber ? "Policy number is recorded." : "No policy number on the claim or policy.");

    case "claim_amount_present":
      return ev(req, claim.claimAmount ? "passed" : "warning",
        claim.claimAmount ? `Claim amount recorded: ${claim.claimAmount}.` : "No claimed amount recorded.");

    case "claim_type_set":
      return ev(req, claim.claimType ? "passed" : "warning",
        claim.claimType ? `Claim type: ${claim.claimType}.` : "Claim type (cashless/reimbursement) not set.",
        claim.claimType ? {} : { status: "needs_review" });

    case "documents_uploaded":
      return ev(req, files.length > 0 ? "passed" : "failed",
        files.length > 0 ? `${files.length} document(s) on file.` : "No documents uploaded for this claim.");

    case "evidence_requirements_met": {
      const outstanding = evidence.filter((e) => EVIDENCE_OUTSTANDING.has(e.status));
      const rejected = evidence.filter((e) => e.status === "rejected");
      if (outstanding.length === 0) {
        return ev(req, "passed", evidence.length ? "All evidence requirements are satisfied." : "No evidence requirements defined yet.");
      }
      const status = rejected.length > 0 ? "failed" : "warning";
      return ev(req, status,
        `${outstanding.length} evidence requirement(s) outstanding (${rejected.length} rejected).`,
        { sourceReferences: outstanding.slice(0, 10).map((e) => ({ evidenceId: e.id, code: e.code, status: e.status })) });
    }

    case "hospital_bill_present": {
      const hasBill = files.some((f) => /bill|invoice|receipt|statement/i.test(`${f.filename} ${f.documentType ?? ""}`))
        || [...fileTypes(snap)].some((t) => /bill|invoice/.test(t));
      return ev(req, hasBill ? "passed" : "needs_review",
        hasBill ? "A bill-like document is on file." : "No hospital bill detected among uploaded documents.",
        hasBill ? {} : { sourceReferences: files.slice(0, 10).map((f) => ({ fileId: f.id, filename: f.filename })) });
    }

    case "discharge_summary_present": {
      const hasSummary = files.some((f) => /discharge|summary/i.test(`${f.filename} ${f.documentType ?? ""}`))
        || [...fileTypes(snap)].some((t) => /discharge|summary|medical_record/.test(t));
      return ev(req, hasSummary ? "passed" : "needs_review",
        hasSummary ? "Discharge summary / medical record on file." : "No discharge summary detected.");
    }

    case "facts_extracted":
      return ev(req, facts.length >= 3 ? "passed" : facts.length > 0 ? "warning" : "needs_review",
        `${facts.length} fact(s) extracted from documents.`);

    case "amounts_consistent": {
      const amounts = facts
        .filter((f) => /amount|total|claimed|bill|sum/i.test(f.factKey))
        .map((f) => Number(String(f.normalizedValue).replace(/[,%\s]/g, "")))
        .filter((n) => Number.isFinite(n));
      if (claim.claimAmount) {
        const claimed = Number(claim.claimAmount.replace(/[,%\s]/g, ""));
        if (Number.isFinite(claimed) && amounts.length > 0) {
          const max = Math.max(...amounts);
          const diverge = Math.abs(max - claimed) / Math.max(claimed, 1) > 0.2;
          return ev(req, diverge ? "warning" : "passed",
            diverge ? `Document totals (${max}) diverge >20% from recorded claim amount (${claimed}).` : "Claim amount is consistent with extracted totals.",
            diverge ? { sourceReferences: [{ claimAmount: claim.claimAmount, extractedMax: max }] } : {});
        }
      }
      return ev(req, "needs_review", "Insufficient amount data to check consistency.");
    }

    case "deadlines_identified": {
      const deadlineFact = facts.find((f) => /deadline|due|intimation|submit/i.test(f.factKey));
      const hasDeadlineEvidence = evidence.some((e) => /deadline/i.test(e.code));
      return ev(req, deadlineFact || hasDeadlineEvidence ? "passed" : "needs_review",
        deadlineFact || hasDeadlineEvidence ? "Deadline information is on record." : "No submission deadline identified yet.");
    }

    case "payment_proof_expected":
      return ev(req, "not_applicable",
        "Informational: reimbursement claims need payment proof at submission.");

    case "preauth_status":
      return ev(req, "needs_review",
        "Cashless claims require insurer/TPA pre-authorization — confirm status manually.");

    default:
      return ev(req, "needs_review", `No evaluator implemented for requirement "${req.code}".`);
  }
}
