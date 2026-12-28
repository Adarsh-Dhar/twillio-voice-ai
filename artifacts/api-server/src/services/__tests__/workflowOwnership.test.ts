import { describe, expect, it, vi, beforeEach } from "vitest";

const { slaClock, externalShare } = vi.hoisted(() => ({
  slaClock: {
    updateMany: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
    findMany: vi.fn(),
  },
  externalShare: {
    findUnique: vi.fn(),
    updateMany: vi.fn(),
  },
}));

vi.mock("@workspace/db-prisma", () => ({
  prisma: { sLAClock: slaClock, externalShare },
}));

import { pauseSLA, resumeSLA } from "../workflows/slaManager";
import { resolveShareToken, revokeShare } from "../coordination/secureSharing";
import { generateShareToken } from "../coordination/secureSharing";

describe("SLA ownership scoping", () => {
  beforeEach(() => vi.clearAllMocks());

  it("pauseSLA only touches clocks belonging to the claim", async () => {
    slaClock.updateMany.mockResolvedValue({ count: 1 });
    await pauseSLA("claim-A", "sla-1");
    expect(slaClock.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "sla-1", claimId: "claim-A", status: "running" }),
    }));
  });

  it("resumeSLA refuses clocks from another claim", async () => {
    // findFirst is claim-scoped — a foreign SLA id returns null.
    slaClock.findFirst.mockResolvedValue(null);
    const result = await resumeSLA("claim-A", "sla-of-claim-B");
    expect(result).toBeNull();
    expect(slaClock.findFirst).toHaveBeenCalledWith({
      where: { id: "sla-of-claim-B", claimId: "claim-A" },
    });
    expect(slaClock.update).not.toHaveBeenCalled();
  });

  it("resumeSLA extends dueAt by the paused duration", async () => {
    const pausedAt = new Date(Date.now() - 60_000);
    const dueAt = new Date(Date.now() + 3_600_000);
    slaClock.findFirst.mockResolvedValue({ id: "sla-1", claimId: "claim-A", status: "paused", pausedAt, dueAt });
    slaClock.update.mockImplementation(async ({ data }: any) => ({ id: "sla-1", ...data }));
    const res = await resumeSLA("claim-A", "sla-1");
    expect(res?.status).toBe("running");
    // dueAt pushed out by ~the paused duration (>= 60s).
    expect(res!.dueAt.getTime()).toBeGreaterThanOrEqual(dueAt.getTime() + 55_000);
  });
});

describe("external share token resolution", () => {
  beforeEach(() => vi.clearAllMocks());

  const live = {
    id: "s1", revokedAt: null, expiresAt: new Date(Date.now() + 3600_000),
    permissions: "upload", maxUses: 1, useCount: 0,
  };

  it("generates high-entropy tokens and stores only the hash", async () => {
    const { token, tokenHash } = generateShareToken();
    expect(token).toMatch(/^sh_[A-Za-z0-9_-]{40,}$/);
    expect(tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(tokenHash).not.toContain(token);
  });

  it("rejects unknown, revoked, expired and exhausted shares", async () => {
    externalShare.findUnique.mockResolvedValue(null);
    expect(await resolveShareToken("sh_nope")).toBeNull();

    externalShare.findUnique.mockResolvedValue({ ...live, revokedAt: new Date() });
    expect(await resolveShareToken("sh_x")).toBeNull();

    externalShare.findUnique.mockResolvedValue({ ...live, expiresAt: new Date(Date.now() - 1000) });
    expect(await resolveShareToken("sh_x")).toBeNull();

    externalShare.findUnique.mockResolvedValue({ ...live, useCount: 1 });
    expect(await resolveShareToken("sh_x")).toBeNull();
  });

  it("resolves a live share", async () => {
    externalShare.findUnique.mockResolvedValue(live);
    const share = await resolveShareToken("sh_valid");
    expect(share?.id).toBe("s1");
  });

  it("revokeShare is claim-scoped", async () => {
    externalShare.updateMany.mockResolvedValue({ count: 1 });
    await revokeShare("s1", "claim-A");
    expect(externalShare.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "s1", claimId: "claim-A", revokedAt: null }),
    }));
  });
});
