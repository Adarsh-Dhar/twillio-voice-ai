import Decimal from "decimal.js";
import {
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

// Uploaded is NOT done — it still needs human/automated verification.
const EVIDENCE_NEEDS_REVIEW = new Set(["uploaded"]);
const EVIDENCE_OUTSTANDING = new Set(["missing", "requested", "rejected"]);

const ISO_CURRENCIES = new Set(
  typeof (Intl as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf === "function"
    ? (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("currency")
    : [],
);

/** Minor-unit decimal places for a valid ISO 4217 currency, or null. */
function currencyScale(currency: string): number | null {
  try {
    const scale = new Intl.NumberFormat("en", {
      style: "currency",
      currency,
    }).resolvedOptions().maximumFractionDigits ?? null;
    // Intl accepts well-formed but unknown codes (e.g. "AAA") — require a
    // real ISO 4217 currency when the platform can enumerate them.
    if (scale !== null && ISO_CURRENCIES.size > 0 && !ISO_CURRENCIES.has(currency.toUpperCase())) {
      return null;
    }
    return scale;
  } catch {
    return null;
  }
}

/**
 * Parse a canonical money string into Decimal using the currency's own
 * minor-unit precision. The extraction layer stores canonical numeric
 * strings (no symbols or locale grouping); anything else — including
 * amounts with more fractional digits than the currency supports —
 * returns null rather than being silently rounded into a pass.
 */
function parseCanonicalMoney(value: string | null, currency: string): Decimal | null {
  if (!value) return null;
  const scale = currencyScale(currency);
  if (scale === null) return null;
  const normalized = value.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(normalized)) return null;
  const fraction = normalized.split(".")[1] ?? "";
  if (fraction.length > scale) return null;
  try {
    const amount = new Decimal(normalized);
    return amount.isFinite() ? amount.toDecimalPlaces(scale) : null;
  } catch {
    return null;
  }
}

/**
 * A document reference only counts as evidence when it points at a file
 * whose extraction actually completed — partial/failed processing and
 * filename-only classification never qualify.
 */
function completedFile(snap: ClaimSnapshot, fileId: string | null | undefined): boolean {
  return !!fileId && snap.files.some((f) => f.id === fileId && f.processingStatus === "completed");
}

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
      // An empty checklist is NOT a passed checklist — readiness cannot be
      // confirmed until the applicable requirements are established.
      if (evidence.length === 0) {
        return ev(req, "needs_review",
          "No evidence requirements have been defined for this claim. Readiness cannot be confirmed until the applicable requirements are established.");
      }
      const outstanding = evidence.filter((e) => EVIDENCE_OUTSTANDING.has(e.status));
      const unverified = evidence.filter((e) => EVIDENCE_NEEDS_REVIEW.has(e.status));
      const rejected = evidence.filter((e) => e.status === "rejected");
      if (outstanding.length === 0 && unverified.length === 0) {
        return ev(req, "passed", "All evidence requirements are satisfied.");
      }
      if (outstanding.length === 0) {
        return ev(req, "needs_review",
          `${unverified.length} evidence requirement(s) uploaded but not yet verified.`,
          { sourceReferences: unverified.slice(0, 10).map((e) => ({ evidenceId: e.id, code: e.code, status: e.status })) });
      }
      const status = rejected.length > 0 ? "failed" : unverified.length > 0 ? "needs_review" : "warning";
      return ev(req, status,
        `${outstanding.length} evidence requirement(s) outstanding, ${unverified.length} awaiting verification (${rejected.length} rejected).`,
        { sourceReferences: [...outstanding, ...unverified].slice(0, 10).map((e) => ({ evidenceId: e.id, code: e.code, status: e.status })) });
    }

    case "hospital_bill_present": {
      // A filename or a heuristic documentType is NOT proof a bill exists —
      // require verified evidence linked to a completed source file, or a
      // source-verified financial fact (quote + page + completed file).
      const verifiedEvidence = evidence.some(
        (item) =>
          /bill|invoice/i.test(`${item.code} ${item.title}`) &&
          item.status === "verified" &&
          completedFile(snap, item.sourceFileId),
      );
      const verifiedFact = facts.some(
        (fact) =>
          fact.factKey === "hospital_bill_total" &&
          fact.verificationStatus === "verified" &&
          !!fact.sourceQuote &&
          fact.sourcePage != null &&
          completedFile(snap, fact.fileId),
      );
      if (verifiedEvidence || verifiedFact) {
        return ev(req, "passed",
          "Hospital bill supported by verified evidence or a source-verified financial fact.");
      }
      const nameOnly = files.some((f) => /bill|invoice|receipt|statement/i.test(f.filename));
      return ev(req, "needs_review",
        nameOnly
          ? "A bill-like filename exists but the document is not yet verified against its source."
          : "A hospital bill has not yet been verified against its source document.",
        { sourceReferences: files.slice(0, 10).map((f) => ({ fileId: f.id, filename: f.filename, documentType: f.documentType, processingStatus: f.processingStatus })) });
    }

    case "discharge_summary_present": {
      const verifiedEvidence = evidence.some(
        (item) =>
          /discharge|summary|medical_record/i.test(`${item.code} ${item.title}`) &&
          item.status === "verified" &&
          completedFile(snap, item.sourceFileId),
      );
      const verifiedFact = facts.some(
        (fact) =>
          // Discharge-summary facts only — a verified diagnosis or admission
          // date from a progress note is not proof a discharge summary exists.
          /discharge|summary|medical_record/i.test(fact.factKey) &&
          fact.verificationStatus === "verified" &&
          !!fact.sourceQuote &&
          fact.sourcePage != null &&
          completedFile(snap, fact.fileId),
      );
      if (verifiedEvidence || verifiedFact) {
        return ev(req, "passed",
          "Discharge summary / medical record supported by verified evidence or a source-verified fact.");
      }
      const nameOnly = files.some((f) => /discharge|summary/i.test(f.filename));
      return ev(req, "needs_review",
        nameOnly
          ? "A discharge-summary-like filename exists but the document is not yet verified against its source."
          : "A discharge summary has not yet been verified against its source document.");
    }

    case "facts_extracted":
      return ev(req, facts.length >= 3 ? "passed" : facts.length > 0 ? "warning" : "needs_review",
        `${facts.length} fact(s) extracted from documents.`);

    case "amounts_consistent": {
      if (!policy?.currency) {
        return ev(req, "needs_review",
          "No policy currency is available. Financial consistency cannot be established.");
      }
      const expectedCurrency = policy.currency.toUpperCase();

      // Compare only document totals, not individual bill items, deposits,
      // co-payments or settlement deductions.
      const totalKeys = new Set(["hospital_bill_total", "claim_total"]);
      const amountFacts = facts.filter(
        (f) => totalKeys.has(f.factKey) && f.verificationStatus === "verified",
      );
      if (amountFacts.length === 0) {
        return ev(req, "needs_review",
          "No verified hospital-bill or claim-total facts are available.");
      }
      const currencyMismatch = amountFacts.filter(
        (f) => !f.currency || f.currency.toUpperCase() !== expectedCurrency,
      );
      if (currencyMismatch.length > 0) {
        return ev(req, "needs_review",
          "Verified monetary facts contain missing or mismatched currencies. Manual reconciliation is required.");
      }
      const parsed = amountFacts
        .map((f) => ({
          value: parseCanonicalMoney(f.normalizedValue, expectedCurrency),
          factKey: f.factKey,
        }))
        .filter((f): f is { value: Decimal; factKey: string } => f.value !== null);
      if (parsed.length === 0) {
        return ev(req, "needs_review",
          "Verified monetary values could not be parsed safely for the policy currency.");
      }
      const claimed = parseCanonicalMoney(claim.claimAmount, expectedCurrency);
      if (!claimed || claimed.lte(0)) {
        return ev(req, "needs_review", "Claim amount is missing or invalid for the policy currency.");
      }
      // Relative tolerance for rounding and minor representation differences.
      const tolerance = claimed.abs().mul("0.02");
      const matched = parsed.some((item) => item.value.minus(claimed).abs().lte(tolerance));
      const scale = currencyScale(expectedCurrency)!;
      const refs = parsed.map((item) => ({
        factKey: item.factKey,
        amount: item.value.toFixed(scale),
        currency: expectedCurrency,
      }));
      if (matched) {
        return ev(req, "passed", "Claim amount reconciles with a verified document total.",
          { sourceReferences: refs });
      }
      return ev(req, "needs_review",
        "Verified financial totals do not reconcile with the claimed amount. Manual reconciliation is required.",
        { sourceReferences: refs });
    }

    case "deadlines_identified": {
      const deadlineFact = facts.find((f) => /deadline|due|intimation|submit/i.test(f.factKey));
      const hasDeadlineEvidence = evidence.some((e) => /deadline/i.test(e.code));
      return ev(req, deadlineFact || hasDeadlineEvidence ? "passed" : "needs_review",
        deadlineFact || hasDeadlineEvidence ? "Deadline information is on record." : "No submission deadline identified yet.");
    }

    case "payment_proof_expected": {
      // Cashless settles directly with the provider — proof of payment to the
      // hospital is genuinely not applicable there.
      if (claim.claimType === "cashless") {
        return ev(req, "not_applicable",
          "Cashless claim — the insurer settles the provider directly; patient payment proof is not required.");
      }
      if (claim.claimType !== "reimbursement") {
        return ev(req, "needs_review",
          "Claim type is not set — cannot determine whether payment proof applies.");
      }
      // Reimbursement: inspect the applicable payment-proof requirement and
      // any linked/verified evidence.
      const proofReq = evidence.find((e) => /payment|receipt|proof/i.test(`${e.code} ${e.title}`));
      if (proofReq) {
        if (proofReq.status === "verified" || proofReq.status === "not_applicable") {
          return ev(req, "passed", `Payment proof requirement satisfied (${proofReq.status}).`,
            { sourceReferences: [{ evidenceId: proofReq.id, status: proofReq.status }] });
        }
        if (proofReq.status === "uploaded") {
          return ev(req, "needs_review", "Payment proof document uploaded but not yet verified.",
            { sourceReferences: [{ evidenceId: proofReq.id, status: proofReq.status }] });
        }
        return ev(req, "warning", `Payment proof requirement is ${proofReq.status}.`,
          { sourceReferences: [{ evidenceId: proofReq.id, status: proofReq.status }] });
      }
      // No dedicated requirement — look for classified payment-proof documents
      // and verified facts. A filename alone is not sufficient.
      const proofDoc = files.find((f) => /receipt|payment|proof/i.test(f.documentType ?? ""));
      if (proofDoc) {
        return ev(req, "needs_review", "A payment-proof document is on file but not yet verified against a requirement.",
          { sourceReferences: [{ fileId: proofDoc.id, documentType: proofDoc.documentType }] });
      }
      const proofFact = facts.find((f) => /payment|receipt|paid/i.test(f.factKey) && f.verificationStatus === "verified");
      if (proofFact) {
        return ev(req, "passed", "Verified payment fact on record.",
          { sourceReferences: [{ factKey: proofFact.factKey }] });
      }
      return ev(req, "needs_review",
        "Reimbursement claim — proof of payment to the hospital is still outstanding.");
    }

    case "preauth_status":
      return ev(req, "needs_review",
        "Cashless claims require insurer/TPA pre-authorization — confirm status manually.");

    default:
      return ev(req, "needs_review", `No evaluator implemented for requirement "${req.code}".`);
  }
}
