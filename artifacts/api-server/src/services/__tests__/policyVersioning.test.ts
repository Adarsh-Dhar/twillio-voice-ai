import { describe, expect, it, vi, beforeEach } from "vitest";

const { policyVersion } = vi.hoisted(() => ({
  policyVersion: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
}));

const tx = { policyVersion };

vi.mock("@workspace/db-prisma", () => ({
  prisma: {
    policyVersion,
    $transaction: vi.fn(async (fn: any) => fn(tx)),
  },
}));
vi.mock("../events/claimEvents", () => ({ recordClaimEvent: vi.fn(async () => ({})) }));

import { prisma } from "@workspace/db-prisma";
import { ensureCurrentVersion, createNewVersion, versionForDate, listVersions } from "../policies/policyVersioning";

describe("policy versioning", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // $transaction must keep working after the reset — it delegates to tx.
    (prisma as any).$transaction.mockImplementation(async (fn: any) => fn(tx));
  });

  it("ensureCurrentVersion reuses the existing current version", async () => {
    policyVersion.findFirst
      .mockResolvedValueOnce({ id: "v1", versionNumber: 1, documentId: "doc-1" })
      .mockResolvedValueOnce(null);
    const v = await ensureCurrentVersion("pol-1", "doc-1");
    expect(v.id).toBe("v1");
    expect(policyVersion.create).not.toHaveBeenCalled();
  });

  it("ensureCurrentVersion creates the next version number when none is current", async () => {
    policyVersion.findFirst
      .mockResolvedValueOnce(null) // no current
      .mockResolvedValueOnce({ versionNumber: 3, id: "v3" }); // latest
    policyVersion.create.mockImplementation(async ({ data }: any) => ({ id: "v4", ...data }));
    const v = await ensureCurrentVersion("pol-1") as any;
    expect(v.versionNumber).toBe(4);
    expect(v.versionStatus).toBe("current");
    expect(v.supersedesVersionId).toBe("v3");
  });

  it("createNewVersion supersedes the current version inside one transaction", async () => {
    policyVersion.findFirst
      .mockResolvedValueOnce({ id: "v1", versionStatus: "current" })
      .mockResolvedValueOnce({ versionNumber: 1, id: "v1" });
    policyVersion.update.mockResolvedValue({});
    policyVersion.create.mockImplementation(async ({ data }: any) => ({ id: "v2", ...data }));
    const v = await createNewVersion({ policyId: "pol-1", effectiveFrom: new Date("2026-01-01") }) as any;
    expect(policyVersion.update).toHaveBeenCalledWith({
      where: { id: "v1" },
      data: expect.objectContaining({ versionStatus: "superseded" }),
    });
    expect(v.versionNumber).toBe(2);
    expect(v.supersedesVersionId).toBe("v1");
  });

  it("versionForDate resolves the window-applicable version, falling back to current", async () => {
    policyVersion.findMany.mockResolvedValue([
      { id: "v2", versionNumber: 2, versionStatus: "current", effectiveFrom: new Date("2026-01-01"), effectiveTo: null },
      { id: "v1", versionNumber: 1, versionStatus: "superseded", effectiveFrom: new Date("2025-01-01"), effectiveTo: new Date("2025-12-31") },
    ]);
    expect((await versionForDate("pol-1", new Date("2025-06-01")))?.id).toBe("v1");
    expect((await versionForDate("pol-1", new Date("2026-06-01")))?.id).toBe("v2");
    // Outside every window → falls back to the current version.
    policyVersion.findMany.mockResolvedValue([
      { id: "v1", versionNumber: 1, versionStatus: "current", effectiveFrom: new Date("2030-01-01"), effectiveTo: null },
    ]);
    expect((await versionForDate("pol-1", new Date("2026-06-01")))?.id).toBe("v1");
  });

  it("listVersions maps rule counts", async () => {
    policyVersion.findMany.mockResolvedValue([
      { id: "v1", versionNumber: 1, versionStatus: "current", effectiveFrom: null, effectiveTo: null, documentId: null, createdAt: new Date(), _count: { coverageRules: 7 } },
    ]);
    const [v] = await listVersions("pol-1");
    expect(v.ruleCount).toBe(7);
    expect(v.versionStatus).toBe("current");
  });
});
