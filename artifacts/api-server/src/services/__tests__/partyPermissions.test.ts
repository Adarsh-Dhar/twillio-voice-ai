import { describe, expect, it, vi, beforeEach } from "vitest";

const { partyAccessGrant } = vi.hoisted(() => ({
  partyAccessGrant: {
    findMany: vi.fn(),
    updateMany: vi.fn(),
    create: vi.fn(),
  },
}));

vi.mock("@workspace/db-prisma", () => ({
  prisma: { partyAccessGrant },
}));

import {
  ACCESS_SCOPES,
  checkPartyAccess,
  grantPartyAccess,
  revokePartyAccess,
} from "../coordination/partyPermissions";

describe("party access grants", () => {
  beforeEach(() => vi.clearAllMocks());

  it("a ClaimParty alone grants nothing — no grants means denied", async () => {
    partyAccessGrant.findMany.mockResolvedValue([]);
    const res = await checkPartyAccess("c1", "party-1", "view_shared_documents");
    expect(res.allowed).toBe(false);
    expect(res.reason).toMatch(/no active access grant/);
  });

  it("requires the exact scope — a different grant does not suffice", async () => {
    partyAccessGrant.findMany.mockResolvedValue([
      { id: "g1", scope: "contact_only" },
    ]);
    const res = await checkPartyAccess("c1", "party-1", "upload_requested_documents");
    expect(res.allowed).toBe(false);
    expect(res.reason).toMatch(/missing scope/);
  });

  it("matching scope allows access", async () => {
    partyAccessGrant.findMany.mockResolvedValue([{ id: "g1", scope: "view_shared_documents" }]);
    const res = await checkPartyAccess("c1", "party-1", "view_shared_documents");
    expect(res.allowed).toBe(true);
    expect(res.scope).toBe("view_shared_documents");
  });

  it("expired/revoked grants are filtered at the query level", async () => {
    partyAccessGrant.findMany.mockResolvedValue([]);
    await checkPartyAccess("c1", "party-1", "contact_only");
    const where = partyAccessGrant.findMany.mock.calls[0][0].where;
    expect(where.revokedAt).toBeNull();
    expect(where.OR).toEqual([{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }]);
  });

  it("grantPartyAccess revokes existing grants before creating (no duplicates)", async () => {
    partyAccessGrant.updateMany.mockResolvedValue({ count: 1 });
    partyAccessGrant.create.mockResolvedValue({ id: "g-new" });
    await grantPartyAccess({
      claimId: "c1", partyId: "p1", accessType: "upload",
      scope: "upload_requested_documents", grantedBy: "owner-1",
    });
    expect(partyAccessGrant.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ claimId: "c1", partyId: "p1", scope: "upload_requested_documents", revokedAt: null }),
    }));
    expect(partyAccessGrant.create).toHaveBeenCalled();
  });

  it("rejects unknown scopes", async () => {
    await expect(grantPartyAccess({
      claimId: "c1", partyId: "p1", accessType: "view",
      scope: "admin_everything" as any, grantedBy: "owner-1",
    })).rejects.toThrow(/scope must be one of/);
    expect(ACCESS_SCOPES).not.toContain("admin_everything" as any);
  });

  it("revokePartyAccess is claim-scoped", async () => {
    partyAccessGrant.updateMany.mockResolvedValue({ count: 1 });
    await revokePartyAccess("g1", "c1");
    expect(partyAccessGrant.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "g1", claimId: "c1", revokedAt: null },
    }));
  });
});
