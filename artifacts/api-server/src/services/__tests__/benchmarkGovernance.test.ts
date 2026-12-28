import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { createdDataset, benchmarkWhere } = vi.hoisted(() => ({
  createdDataset: { current: null as any },
  benchmarkWhere: { current: null as any },
}));

vi.mock("@workspace/db-prisma", () => ({
  prisma: {
    costBenchmarkObservation: {
      findMany: async (args: any) => {
        benchmarkWhere.current = args?.where;
        return [];
      },
    },
    costBenchmarkDataset: {
      create: async ({ data }: any) => {
        createdDataset.current = data;
        return { id: "ds-1", ...data };
      },
      findMany: async () => [],
      findUnique: async ({ where }: any) => ({
        id: where?.id ?? "ds-1",
        approvalStatus: "pending_review",
        sourceReliability: "unverified",
        sourceUrl: "https://irdai.gov.in/x",
        license: "government-public",
        methodology: "official tariff schedule",
      }),
      update: async ({ data }: any) => ({ id: "ds-1", ...data }),
      updateMany: async () => ({ count: 1 }),
    },
    valuationRun: { findMany: async () => [], findFirst: async () => null },
    medicalExpenseItem: { findMany: async () => [] },
    claimDispute: { findFirst: async () => null },
  },
}));

vi.mock("../../services/valuation/settlementValuator", () => ({ runValuation: vi.fn() }));
vi.mock("../../services/valuation/valuationExplanation", () => ({ explainValuation: vi.fn() }));
vi.mock("../../services/valuation/expenseExtractor", () => ({ extractExpenseItems: vi.fn() }));
vi.mock("../../services/events/claimEvents", () => ({ recordClaimEvent: vi.fn(async () => ({})) }));

const ADMIN = "admin-account-1";

describe("benchmark governance", () => {
  let server: ReturnType<ReturnType<typeof express>["listen"]>;
  let base = "";

  beforeAll(async () => {
    process.env.PLATFORM_ADMIN_ACCOUNT_IDS = ADMIN;
    const [
      { default: claimValuationRouter },
      { default: adminBenchmarksRouter },
      { requirePlatformAdmin },
      { findBenchmarks, importBenchmarkDataset },
    ] = await Promise.all([
      import("../../routes/claimValuation"),
      import("../../routes/adminBenchmarks"),
      import("../../lib/platformAdmin"),
      import("../valuation/benchmarkRetriever"),
    ]);
    void findBenchmarks;
    void importBenchmarkDataset;

    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.userId = String(req.headers["x-user"] ?? "");
      next();
    });
    app.use("/claims/:claimId/valuation", (_req: any, res: any, next: any) => {
      res.locals.claim = { id: "claim-1" };
      next();
    }, claimValuationRouter);
    app.use("/admin/benchmarks", requirePlatformAdmin, adminBenchmarksRouter);
    await new Promise<void>((done) => {
      server = app.listen(0, () => done());
    });
    base = `http://localhost:${(server.address() as { port: number }).port}`;
  });

  afterAll(() => {
    delete process.env.PLATFORM_ADMIN_ACCOUNT_IDS;
    server.close();
  });

  const call = (path: string, init: RequestInit = {}, user = "user-1") =>
    fetch(`${base}${path}`, {
      ...init,
      headers: { "content-type": "application/json", "x-user": user, ...(init.headers ?? {}) },
    });

  it("policyholders cannot import benchmark datasets", async () => {
    const res = await call("/claims/claim-1/valuation/benchmarks", {
      method: "POST",
      body: JSON.stringify({ source: "Random blog", sourceReliability: "official", observations: [{ procedureCode: "X", observedLow: "1", observedMedian: "2", observedHigh: "3" }] }),
    });
    // Route removed entirely — no public import endpoint exists.
    expect(res.status).toBe(404);
  });

  it("ordinary users cannot reach the admin benchmark API", async () => {
    const res = await call("/admin/benchmarks", {
      method: "POST",
      body: JSON.stringify({ source: "x", observations: [] }),
    });
    expect(res.status).toBe(403);
  });

  it("imports always land as pending_review + unverified regardless of claimed reliability", async () => {
    const res = await call("/admin/benchmarks", {
      method: "POST",
      body: JSON.stringify({
        source: "IRDAI bulletin",
        sourceReliability: "official",
        sourceUrl: "https://irdai.gov.in/x",
        observations: [{ procedureCode: "SUR-01", observedLow: "1000", observedMedian: "2000", observedHigh: "3000" }],
      }),
    }, ADMIN);
    expect(res.status).toBe(201);
    expect(createdDataset.current.approvalStatus).toBe("pending_review");
    expect(createdDataset.current.sourceReliability).toBe("unverified");
    expect(createdDataset.current.submittedBy).toBe(ADMIN);
  });

  it("rejects invalid observation amounts", async () => {
    const res = await call("/admin/benchmarks", {
      method: "POST",
      body: JSON.stringify({
        source: "bad data",
        observations: [{ procedureCode: "X", observedLow: "5000", observedMedian: "100", observedHigh: "3000" }],
      }),
    }, ADMIN);
    expect(res.status).toBe(400);
  });

  it("approval is the only path to authoritative status and records the reviewer", async () => {
    const res = await call("/admin/benchmarks/ds-1/approve", {
      method: "POST",
      body: JSON.stringify({ sourceReliability: "official" }),
    }, ADMIN);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.approvalStatus).toBe("approved");
    expect(body.reviewedBy).toBe(ADMIN);
    expect(body.reviewedAt).toBeTruthy();
  });

  it("refuses official reliability without an audited source review trail", async () => {
    const app2 = express();
    app2.use(express.json());
    app2.use((req: any, _res: any, next: any) => {
      req.userId = String(req.headers["x-user"] ?? "");
      next();
    });
    const { default: adminBenchmarksRouter } = await import("../../routes/adminBenchmarks");
    const { requirePlatformAdmin } = await import("../../lib/platformAdmin");
    // Point the dataset mock at a record missing sourceUrl/license/methodology.
    const prismaMod = await import("@workspace/db-prisma");
    const orig = prismaMod.prisma.costBenchmarkDataset.findUnique;
    prismaMod.prisma.costBenchmarkDataset.findUnique = (async () => ({
      id: "ds-bare",
      approvalStatus: "pending_review",
      sourceReliability: "unverified",
      sourceUrl: null,
      license: null,
      methodology: null,
    })) as any;
    app2.use("/admin/benchmarks", requirePlatformAdmin, adminBenchmarksRouter);
    const srv = app2.listen(0);
    try {
      const port = (srv.address() as { port: number }).port;
      const res = await fetch(`http://localhost:${port}/admin/benchmarks/ds-bare/approve`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-user": ADMIN },
        body: JSON.stringify({ sourceReliability: "official" }),
      });
      expect(res.status).toBe(400);
    } finally {
      prismaMod.prisma.costBenchmarkDataset.findUnique = orig;
      srv.close();
    }
  });

  it("benchmark retrieval only queries approved, reliable, in-window datasets", async () => {
    benchmarkWhere.current = null;
    const res = await call("/claims/claim-1/valuation/benchmarks?procedureCode=SUR-01");
    expect(res.status).toBe(200);
    const where = benchmarkWhere.current;
    expect(where).toBeTruthy();
    expect(where.dataset.approvalStatus).toBe("approved");
    expect(where.dataset.sourceReliability.in).toEqual(expect.arrayContaining(["official", "licensed"]));
    expect(where.dataset.AND).toHaveLength(2); // effective + expiry windows
  });
});
