/**
 * Deterministic deduction classification. Insurer reasons are free text —
 * classify into canonical categories by keyword rules.
 */

export const DEDUCTION_CATEGORIES = [
  "room_rent_cap", "co_payment", "deductible", "sub_limit",
  "non_payable", "tariff", "duplicate", "unexplained", "other",
] as const;
export type DeductionCategory = (typeof DEDUCTION_CATEGORIES)[number];

const RULES: [DeductionCategory, RegExp][] = [
  ["room_rent_cap", /room|rent|boarding|accommodation|icu|ward|per.?day|daily/i],
  ["co_payment", /co-?pay|copay|percentage.*pay/i],
  ["deductible", /deductible|excess/i],
  ["sub_limit", /sub.?limit|capped|cap of|maximum.*limit/i],
  ["duplicate", /duplicate|already.*claim|repeat/i],
  ["tariff", /tariff|reasonable.*charge|market rate|negotiated rate/i],
  ["non_payable", /not.*covered|non.?payable|excluded|as per policy|policy.*exclusion/i],
];

export function classifyDeduction(reason: string | null | undefined): DeductionCategory {
  if (!reason) return "unexplained";
  for (const [category, re] of RULES) {
    if (re.test(reason)) return category;
  }
  return reason.trim() ? "other" : "unexplained";
}
