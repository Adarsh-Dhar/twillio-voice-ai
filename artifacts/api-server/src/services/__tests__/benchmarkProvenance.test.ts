import { describe, expect, it, vi, beforeEach } from "vitest";

const { costBenchmarkObservation, costBenchmarkDataset } = vi.hoisted(() => ({
  costBenchmarkObservation: { findMany: vi.fn() },
  costBenchmarkDataset: { create: vi.fn() },
}));

vi.mock("@workspace/db-prisma", () => ({
  prisma: { costBenchmarkObservation, costBenchmarkDataset },
}));

import { findBenchmarks, importBenchmarkDataset } from "../valuation/benchmarkRetriever";

describe("benchmark provenance", () => {
  beforeEach(() => vi.clearAllMocks());

  it("only queries approved, reliable, in-window datasets", async () => {
    costBenchmarkObservation.findMany.mockResolvedValue([]);
    await findBenchmarks({ procedureCode: "SUR-01", jurisdiction: "IN" });
    const where = costBenchmarkObservation.findMany.mock.calls[0][0].where;
    expect(where.dataset.approvalStatus).toBe("approved");
    expect(where.dataset.sourceReliability.in).toEqual(["official", "licensed"]);
    // Effective + expiry windows enforced via AND clauses.
    expect(where.dataset.AND).toHaveLength(2);
    expect(where.dataset.jurisdiction).toBe("IN");
  });

  it("maps provenance fields through to the caller", async () => {
    costBenchmarkObservation.findMany.mockResolvedValue([{
      procedureCode: "SUR-01", region: "south", observedLow: "100", observedMedian: "200",
      observedHigh: "300", currency: "INR", sampleSize: 50, observedAt: new Date("2025-01-01"),
      dataset: {
        source: "IRDAI", sourceUrl: "https://irdai.gov.in/x", license: "gov",
        methodology: "tariff", sourceReliability: "official", approvalStatus: "approved",
        effectiveDate: null, expiryDate: null,
      },
    }]);
    const [m] = await findBenchmarks({ procedureCode: "SUR-01" });
    expect(m.source).toBe("IRDAI");
    expect(m.sourceUrl).toBe("https://irdai.gov.in/x");
    expect(m.license).toBe("gov");
    expect(m.methodology).toBe("tariff");
    expect(m.sourceReliability).toBe("official");
    expect(m.observedMedian).toBe("200");
  });

  it("imports always land pending_review + unverified — never self-declared official", async () => {
    costBenchmarkDataset.create.mockImplementation(async ({ data }: any) => ({ id: "ds", ...data }));
    await importBenchmarkDataset({
      source: "Random blog",
      sourceReliability: "official" as any, // not part of the signature — ignored
      observations: [{ procedureCode: "X", observedLow: "1", observedMedian: "2", observedHigh: "3" }],
    } as any);
    const data = costBenchmarkDataset.create.mock.calls[0][0].data;
    expect(data.approvalStatus).toBe("pending_review");
    expect(data.sourceReliability).toBe("unverified");
  });
});
