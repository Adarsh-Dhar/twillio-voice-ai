import { describe, expect, it, vi, beforeEach } from "vitest";

const { externalShare } = vi.hoisted(() => ({
  externalShare: { findUnique: vi.fn() },
}));

vi.mock("@workspace/db-prisma", () => ({
  prisma: { externalShare },
}));

import { claimShareUse } from "../coordination/secureSharing";

describe("claimShareUse atomic consumption", () => {
  beforeEach(() => vi.clearAllMocks());

  it("wins the race only when the conditional UPDATE returns a row", async () => {
    const tx = { $queryRaw: vi.fn().mockResolvedValue([{ id: "s1" }]) } as any;
    expect(await claimShareUse(tx, "s1")).toBe(true);
    const [strings, ...values] = tx.$queryRaw.mock.calls[0];
    const sql = (strings as TemplateStringsArray).join("?");
    expect(sql).toContain('"useCount" < "maxUses"');
    expect(sql).toContain('"revokedAt" IS NULL');
    expect(sql).toContain("RETURNING id");
    expect(values).toContain("s1");
  });

  it("loses the race when another request consumed the share first", async () => {
    const tx = { $queryRaw: vi.fn().mockResolvedValue([]) } as any;
    expect(await claimShareUse(tx, "s1")).toBe(false);
  });
});
