import { describe, expect, it, vi } from "vitest";
import {
  parseRequirements,
  selectReadinessTemplate,
} from "../readiness/readinessTemplates";

vi.mock("@workspace/db-prisma", () => ({
  prisma: { readinessTemplate: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() } },
}));

import { prisma } from "@workspace/db-prisma";

describe("readiness template parsing", () => {
  it("drops malformed requirements and sanitizes fields", () => {
    const reqs = parseRequirements([
      { code: "c1", title: "T", category: "documentation", severity: "blocker", description: "d" },
      { code: "", title: "no code" },
      { code: "bad-cat", title: "T2", category: "nonsense", severity: "extreme" },
      "not-an-object",
      null,
    ]);
    expect(reqs).toHaveLength(2);
    expect(reqs[0].severity).toBe("blocker");
    // Invalid enum values fall back to safe defaults.
    expect(reqs[1].category).toBe("documentation");
    expect(reqs[1].severity).toBe("warning");
  });

  it("returns empty for non-array input", () => {
    expect(parseRequirements(null)).toEqual([]);
    expect(parseRequirements({})).toEqual([]);
  });
});

describe("readiness template selection", () => {
  it("prefers the most specific insurer+product template in-window", async () => {
    vi.mocked(prisma.readinessTemplate.findMany).mockResolvedValue([
      { id: "t1", claimType: "reimbursement", jurisdiction: null, policyProduct: null, insurerDirectoryId: "ins-1", requirements: [{ code: "a", title: "A", category: "documentation", severity: "info", description: "" }], version: 1, effectiveFrom: null, effectiveTo: null },
      { id: "t2", claimType: "reimbursement", jurisdiction: null, policyProduct: "plan-x", insurerDirectoryId: "ins-1", requirements: [{ code: "b", title: "B", category: "documentation", severity: "info", description: "" }], version: 3, effectiveFrom: null, effectiveTo: null },
      { id: "t3", claimType: "generic", jurisdiction: null, policyProduct: null, insurerDirectoryId: null, requirements: [{ code: "g", title: "G", category: "documentation", severity: "info", description: "" }], version: 1, effectiveFrom: null, effectiveTo: null },
    ] as any);
    const sel = await selectReadinessTemplate({ claimType: "reimbursement", jurisdiction: "IN", insurerDirectoryId: "ins-1", policyProduct: "plan-x" });
    expect(sel.source).toBe("database");
    expect(sel.id).toBe("t2"); // insurer(4)+product(2)+claimType(2) beats insurer-only(4+2)=6? t2=8
  });

  it("ignores templates outside their effective window", async () => {
    vi.mocked(prisma.readinessTemplate.findMany).mockResolvedValue([
      { id: "old", claimType: "reimbursement", jurisdiction: null, policyProduct: null, insurerDirectoryId: null, requirements: [{ code: "a", title: "A", category: "documentation", severity: "info", description: "" }], version: 1, effectiveFrom: null, effectiveTo: new Date(Date.now() - 86400_000) },
    ] as any);
    const sel = await selectReadinessTemplate({ claimType: "reimbursement", jurisdiction: null, insurerDirectoryId: null, policyProduct: null });
    expect(sel.source).toBe("builtin");
  });

  it("falls back to built-in requirements when DB has no match", async () => {
    vi.mocked(prisma.readinessTemplate.findMany).mockResolvedValue([]);
    const sel = await selectReadinessTemplate({ claimType: "cashless", jurisdiction: null, insurerDirectoryId: null, policyProduct: null });
    expect(sel.source).toBe("builtin");
    expect(sel.requirements.some((r) => r.code === "preauth_status")).toBe(true);
  });
});
