/**
 * Deterministic expense categorization. Keyword rules only — no AI.
 */

export const EXPENSE_CATEGORIES = [
  "room", "surgery", "medicine", "diagnostic", "equipment",
  "professional_fee", "consumable", "hospital_charge", "other",
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

const RULES: [ExpenseCategory, RegExp][] = [
  ["room", /room|rent|boarding|accommodation|icu|ward|bed\s*charge/i],
  ["surgery", /surgery|operation|ot\b|anesthesia|anaesthesia|surgeon|theatre|procedure/i],
  ["medicine", /medicine|drug|pharma|tablet|injection|iv\b|syrup|capsule/i],
  ["diagnostic", /x-?ray|mri|ct\b|scan|ultrasound|pathology|lab|test|diagnostic|radiology/i],
  ["equipment", /equipment|implant|stent|prosthe|wheelchair|crutch|device/i],
  ["professional_fee", /doctor|physician|consultation|visit fee|nursing|attendant|professional/i],
  ["consumable", /consumable|syringe|glove|catheter|bandage|disposable|gauge/i],
];

export function normalizeExpenseCategory(description: string): ExpenseCategory {
  for (const [category, re] of RULES) {
    if (re.test(description)) return category;
  }
  return "hospital_charge";
}

/** Normalize a raw amount string/number to a safe decimal string. */
export function normalizeAmount(v: unknown): string | null {
  if (v == null) return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[,%\s]/g, ""));
  if (!Number.isFinite(n) || n < 0) return null;
  return n.toFixed(2);
}
