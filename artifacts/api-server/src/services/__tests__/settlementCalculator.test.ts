import { describe, expect, it } from "vitest";
import { computeSettlement, toPaise, fromPaise } from "../disputes/settlementCalculator";
import { parseSettlementItems } from "../disputes/settlementExtractor";

describe("settlement calculator", () => {
  it("computes exact decimal totals", () => {
    const result = computeSettlement([
      { description: "Room rent", claimedAmount: "50000.00", approvedAmount: "35000.00", deductionReason: "Category cap" },
      { description: "Medicines", claimedAmount: "12500.50", approvedAmount: "12500.50" },
      { description: "ICU", claimedAmount: "75000.25", approvedAmount: "60000.00" },
    ]);
    expect(result.totalClaimed).toBe("137500.75");
    expect(result.totalApproved).toBe("107500.50");
    expect(result.totalDeducted).toBe("30000.25");
    expect(result.items[0].difference).toBe("15000.00");
  });

  it("handles Indian-format and comma amounts", () => {
    expect(toPaise("1,37,000.00")).toBe(13700000);
    expect(toPaise("₹ 1,000.50")).toBe(100050);
    expect(fromPaise(123456)).toBe("1234.56");
  });

  it("flags unexplained differences vs aggregate amounts", () => {
    const result = computeSettlement(
      [{ description: "X", claimedAmount: "100.00", approvedAmount: "80.00" }],
      { claimedAmount: "150.00", offeredAmount: "80.00" },
    );
    expect(result.unexplainedDifferences).toHaveLength(1);
    expect(result.unexplainedDifferences[0].field).toBe("claimedAmount");
  });

  it("returns zero totals for empty items", () => {
    const r = computeSettlement([]);
    expect(r.totalClaimed).toBe("0.00");
    expect(r.totalDisputed).toBe("0.00");
  });
});

describe("parseSettlementItems", () => {
  it("drops malformed items and normalizes amounts", () => {
    const items = parseSettlementItems([
      { description: "Room", claimedAmount: "50,000", approvedAmount: "35,000", deductionReason: "cap" },
      { description: "", claimedAmount: "1", approvedAmount: "1" },
      { description: "Bad", claimedAmount: "abc", approvedAmount: "1" },
      "not an object",
    ]);
    expect(items).toHaveLength(1);
    expect(items[0].claimedAmount).toBe("50000.00");
  });
});
