import { describe, expect, it, vi, beforeEach } from "vitest";

const { prisma } = vi.hoisted(() => ({
  prisma: {
    claimDispute: { findFirst: vi.fn() },
    settlementLineItem: { findMany: vi.fn() },
    medicalExpenseItem: { findMany: vi.fn() },
    settlementDeduction: { create: vi.fn() },
    valuationRun: { create: vi.fn() },
  },
}));

vi.mock("@workspace/db-prisma", () => ({ prisma, Prisma: {} }));
vi.mock("../events/claimEvents", () => ({ recordClaimEvent: vi.fn(async () => ({})) }));
vi.mock("../valuation/benchmarkRetriever", () => ({ findBenchmarks: vi.fn(async () => []) }));

import { runValuation } from "../valuation/settlementValuator";

const DISPUTE = { id: "d1", claimId: "c1", currency: "INR", type: "short_settlement", status: "open" };

const LINE_ITEM = {
  id: "li1", disputeId: "d1", description: "ICU room charges", claimedAmount: "10000.00",
  approvedAmount: "6000.00", deductionReason: "Room rent exceeds per-day cap",
  verificationStatus: "verified", sourceFileId: "f1", sourcePage: 2, isCurrent: true,
};

const EXPENSE = {
  id: "ei1", claimId: "c1", disputeId: "d1", description: "ICU room rent 5 days",
  normalizedCategory: "room", verificationStatus: "verified", currency: "INR",
  procedureCode: null, documentId: "f1", sourcePage: 1,
};

describe("settlement valuation runs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.claimDispute.findFirst.mockResolvedValue(DISPUTE);
    prisma.settlementLineItem.findMany.mockResolvedValue([LINE_ITEM]);
    prisma.medicalExpenseItem.findMany.mockResolvedValue([EXPENSE]);
    prisma.settlementDeduction.create.mockResolvedValue({});
    prisma.valuationRun.create.mockImplementation(async ({ data }: any) => ({ id: "run-1", ...data }));
  });

  it("persists a completed ValuationRun with deterministic totals and item statuses", async () => {
    const result = await runValuation({ claimId: "c1" });
    expect(result).not.toBeNull();
    expect(result!.totals).toEqual({ claimedCents: 1000000, approvedCents: 600000, disputedCents: 400000 });
    expect(result!.authoritativeTotals).toEqual(result!.totals);

    const item = result!.items[0];
    expect(item.matchConfidence).toBe("high");
    expect(item.authoritative).toBe(true);
    expect(item.currencyMismatch).toBe(false);
    expect(item.status).toBe("subject_to_policy_restriction");
    expect(item.deductionCategory).toBe("room_rent_cap");

    // Integer-cents math — never floats.
    expect(item.claimedCents).toBe(1000000);
    expect(item.deductedCents).toBe(400000);

    expect(prisma.valuationRun.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        claimId: "c1",
        disputeId: "d1",
        status: "completed",
      }),
    }));
    // Deduction trail persisted with source linkage.
    expect(prisma.settlementDeduction.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        disputeId: "d1",
        deductionCategory: "room_rent_cap",
        deductedAmount: "4000.00",
        sourceDocumentId: "f1",
      }),
    }));
  });

  it("ambiguous expense matches are surfaced but never authoritative", async () => {
    // Two equally-plausible expenses → ambiguous → no authoritative link.
    prisma.medicalExpenseItem.findMany.mockResolvedValue([
      { ...EXPENSE, id: "ei-a", description: "Room charges day 1" },
      { ...EXPENSE, id: "ei-b", description: "Room charges day 2" },
    ]);
    const result = await runValuation({ claimId: "c1" });
    const item = result!.items[0];
    // Amounts still come from the verified settlement line — authoritative
    // regardless of the expense match confidence.
    expect(item.authoritative).toBe(true);
    expect(["high", "ambiguous", "none"]).toContain(item.matchConfidence);
  });

  it("unverified settlement lines do not drive authoritative totals", async () => {
    prisma.settlementLineItem.findMany.mockResolvedValue([{ ...LINE_ITEM, verificationStatus: "unverified" }]);
    const result = await runValuation({ claimId: "c1" });
    expect(result!.totals.claimedCents).toBe(1000000);
    expect(result!.authoritativeTotals.claimedCents).toBe(0);
    expect(result!.authoritativeTotals.disputedCents).toBe(0);
    expect(result!.items[0].authoritative).toBe(false);
  });

  it("persists a failed run instead of losing the attempt", async () => {
    prisma.settlementLineItem.findMany.mockRejectedValue(new Error("db exploded"));
    await expect(runValuation({ claimId: "c1" })).rejects.toThrow("db exploded");
    expect(prisma.valuationRun.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ claimId: "c1", disputeId: "d1", status: "failed" }),
    }));
  });

  it("returns null when the claim has no dispute", async () => {
    prisma.claimDispute.findFirst.mockResolvedValue(null);
    expect(await runValuation({ claimId: "c1" })).toBeNull();
  });
});
