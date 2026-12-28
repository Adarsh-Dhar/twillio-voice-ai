import { describe, expect, it, vi, beforeEach } from "vitest";

const { prisma, importBenchmarkDataset } = vi.hoisted(() => ({
  prisma: {
    costBenchmarkDataset: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    adminAuditEvent: { create: vi.fn() },
  },
  importBenchmarkDataset: vi.fn(),
}));

vi.mock("@workspace/db-prisma", () => ({
  prisma,
  Prisma: { PrismaClientKnownRequestError: class extends Error { code = ""; } },
}));
vi.mock("../valuation/benchmarkRetriever", () => ({ importBenchmarkDataset }));

import benchmarksRouter from "../../routes/adminBenchmarks";

function mockRes() {
  const res: any = {
    statusCode: 200,
    status(code: number) { this.statusCode = code; return this; },
    json: vi.fn(function (this: any, body: any) { this.body = body; return this; }),
  };
  return res;
}

function drive(method: string, url: string, body: any = {}) {
  const req = { method, url, body, params: {}, query: {}, userId: "admin-1", headers: {} } as any;
  const res = mockRes();
  return new Promise<any>((resolve) => {
    (benchmarksRouter as any).handle(req, res, () => resolve(res));
    setImmediate(() => setImmediate(() => resolve(res)));
  });
}

const validImport = {
  source: "National Health Cost Survey",
  sourceUrl: "https://example.org/dataset",
  license: "CC-BY-4.0",
  methodology: "Survey of 500 hospitals",
  jurisdiction: "IN",
  observations: [{
    procedureCode: "XYZ123",
    observedLow: "1000", observedMedian: "5000", observedHigh: "9000",
    currency: "INR", sampleSize: 500, observedAt: "2026-01-01",
  }],
};

describe("admin benchmark datasets", () => {
  beforeEach(() => vi.clearAllMocks());

  it("imports always land pending_review — never directly authoritative", async () => {
    importBenchmarkDataset.mockResolvedValue({ id: "d1", approvalStatus: "pending_review" });
    const res = await drive("POST", "/", validImport);
    expect(res.statusCode).toBe(201);
    expect(importBenchmarkDataset).toHaveBeenCalledWith(expect.objectContaining({
      source: "National Health Cost Survey",
      submittedBy: "admin-1",
    }));
  });

  it("rejects imports without a cited source", async () => {
    const res = await drive("POST", "/", { ...validImport, source: "" });
    expect(res.statusCode).toBe(400);
    expect(importBenchmarkDataset).not.toHaveBeenCalled();
  });

  it("rejects observations with low > median or median > high", async () => {
    const res = await drive("POST", "/", {
      ...validImport,
      observations: [{ ...validImport.observations[0], observedLow: "9000", observedMedian: "5000", observedHigh: "1000" }],
    });
    expect(res.statusCode).toBe(400);
  });

  it("approving as official requires sourceUrl, license and methodology", async () => {
    prisma.costBenchmarkDataset.findUnique.mockResolvedValue({
      id: "d1", approvalStatus: "pending_review", sourceReliability: "unverified",
      sourceUrl: null, license: null, methodology: null,
    });
    const res = await drive("POST", "/d1/approve", { sourceReliability: "official" });
    expect(res.statusCode).toBe(400);
    expect(prisma.costBenchmarkDataset.update).not.toHaveBeenCalled();
  });

  it("approving with a non-official reliability succeeds", async () => {
    prisma.costBenchmarkDataset.findUnique.mockResolvedValue({
      id: "d1", approvalStatus: "pending_review", sourceReliability: "unverified",
      sourceUrl: null, license: null, methodology: null,
    });
    prisma.costBenchmarkDataset.update.mockResolvedValue({ id: "d1", approvalStatus: "approved" });
    const res = await drive("POST", "/d1/approve", { sourceReliability: "licensed" });
    expect(res.statusCode).toBe(200);
    expect(prisma.costBenchmarkDataset.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ approvalStatus: "approved", sourceReliability: "licensed" }),
    }));
  });

  it("retired datasets cannot be approved", async () => {
    prisma.costBenchmarkDataset.findUnique.mockResolvedValue({
      id: "d1", approvalStatus: "retired", sourceReliability: "official",
      sourceUrl: "u", license: "l", methodology: "m",
    });
    const res = await drive("POST", "/d1/approve", { sourceReliability: "official" });
    expect(res.statusCode).toBe(409);
  });

  it("reject and retire record admin audit events", async () => {
    prisma.costBenchmarkDataset.updateMany.mockResolvedValue({ count: 1 });
    await drive("POST", "/d1/reject", { reason: "bad data" });
    await drive("POST", "/d1/retire", {});
    expect(prisma.adminAuditEvent.create).toHaveBeenCalledTimes(2);
  });
});
