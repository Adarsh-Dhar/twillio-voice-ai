import { describe, expect, it } from "vitest";
import { normalizeExpenseCategory, normalizeAmount, EXPENSE_CATEGORIES } from "../valuation/expenseNormalizer";
import { mapProcedureCode } from "../valuation/procedureMapper";
import { classifyDeduction, DEDUCTION_CATEGORIES } from "../valuation/deductionClassifier";

describe("expense normalization", () => {
  it("categorizes descriptions deterministically", () => {
    expect(normalizeExpenseCategory("ICU room rent per day")).toBe("room");
    expect(normalizeExpenseCategory("Appendectomy operation charges")).toBe("surgery");
    expect(normalizeExpenseCategory("Ceftriaxone injection 1 vial")).toBe("medicine");
    expect(normalizeExpenseCategory("MRI brain scan")).toBe("diagnostic");
    expect(normalizeExpenseCategory("Consultation fee Dr. Rao")).toBe("professional_fee");
    expect(normalizeExpenseCategory("Syringe and gauze consumables")).toBe("consumable");
    expect(normalizeExpenseCategory("Miscellaneous charges")).toBe("hospital_charge");
    for (const c of [normalizeExpenseCategory("x")]) expect(EXPENSE_CATEGORIES).toContain(c);
  });

  it("normalizeAmount produces decimal-safe strings and rejects bad input", () => {
    expect(normalizeAmount("1,25,000.50")).toBe("125000.50");
    expect(normalizeAmount(100)).toBe("100.00");
    expect(normalizeAmount("-5")).toBeNull();
    expect(normalizeAmount("abc")).toBeNull();
    expect(normalizeAmount(null)).toBeNull();
  });
});

describe("procedure mapping", () => {
  it("maps descriptions to stable generic codes", () => {
    expect(mapProcedureCode("Emergency appendectomy")).toBe("PROC-GENERAL-SURGERY");
    expect(mapProcedureCode("Fracture of knee joint")).toBe("PROC-ORTHOPEDIC");
    expect(mapProcedureCode("Hemoglobin test")).toBe("LAB-BLOOD");
    expect(mapProcedureCode("Ultrasound abdomen")).toBe("IMG-USG");
    expect(mapProcedureCode("random item")).toBeNull();
  });
});

describe("deduction classification", () => {
  it("classifies insurer reasons into canonical categories", () => {
    expect(classifyDeduction("Room rent exceeds per-day cap")).toBe("room_rent_cap");
    expect(classifyDeduction("20% co-payment applies")).toBe("co_payment");
    expect(classifyDeduction("Annual deductible not met")).toBe("deductible");
    expect(classifyDeduction("Sub-limit for AYUSH treatment")).toBe("sub_limit");
    expect(classifyDeduction("Charge not covered under policy")).toBe("non_payable");
    expect(classifyDeduction("Tariff differs from market rate")).toBe("tariff");
    expect(classifyDeduction("Already claimed in previous policy year")).toBe("duplicate");
    expect(classifyDeduction("Some odd reason")).toBe("other");
    expect(classifyDeduction(null)).toBe("unexplained");
    expect(classifyDeduction("")).toBe("unexplained");
    for (const c of [classifyDeduction("x")]) expect(DEDUCTION_CATEGORIES).toContain(c);
  });
});
