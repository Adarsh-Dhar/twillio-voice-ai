import type { FilePages } from "../documents/factExtractor";

export interface ExtractedPolicyFields {
  policyNumber: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  sumInsured: string | null;
  policyholderName: string | null;
  coverageHints: string[];
}

const POLICY_NO = /policy\s*(?:no\.?|number|#)?\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-/]{4,29})/i;
const DATE = /(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{2,4})/i;
const SUM_INSURED = /(?:sum\s*insured|sum\s*assured|coverage\s*amount|insured\s*amount)[^\d]{0,40}(?:rs\.?|inr|₹)?\s*([\d,]+(?:\.\d{1,2})?)/i;
const NAME = /policyholder(?:'s)?\s*name\s*[:\-]?\s*([A-Za-z .&'-]{3,80})/i;

/** Deterministic extraction of core policy fields from page text. No invention. */
export function extractPolicyFields(files: FilePages[]): ExtractedPolicyFields {
  const text = files
    .flatMap((f) => f.pages.map((p) => p.text))
    .join("\n")
    .slice(0, 200_000);

  const policyNumber = POLICY_NO.exec(text)?.[1]?.trim() ?? null;
  const sumInsuredRaw = SUM_INSURED.exec(text)?.[1];
  const sumInsured = sumInsuredRaw ? Number(sumInsuredRaw.replace(/,/g, "")).toFixed(2) : null;
  const name = NAME.exec(text)?.[1]?.trim() ?? null;

  const dates = [...text.matchAll(new RegExp(DATE.source, "gi"))].map((m) => m[1]);
  const toIso = (d: string) => {
    const t = new Date(d);
    return Number.isNaN(t.getTime()) ? null : t.toISOString().slice(0, 10);
  };

  const coverageHints = [
    /room rent|room\s*&\s*board/i.test(text) ? "room_rent" : null,
    /pre[-\s]?and[-\s]?post\s*hospital/i.test(text) ? "hospitalization" : null,
    /daycare|day\s*care/i.test(text) ? "daycare" : null,
    /maternity/i.test(text) ? "maternity" : null,
    /ambulance/i.test(text) ? "ambulance" : null,
    /organ\s*donor/i.test(text) ? "organ_donor" : null,
  ].filter((x): x is string => !!x);

  return {
    policyNumber,
    effectiveFrom: dates[0] ? toIso(dates[0]) : null,
    effectiveTo: dates[1] ? toIso(dates[1]) : null,
    sumInsured: sumInsured && Number(sumInsured) > 0 ? sumInsured : null,
    policyholderName: name,
    coverageHints,
  };
}
