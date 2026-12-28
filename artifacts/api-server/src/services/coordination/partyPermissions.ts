import { prisma } from "@workspace/db-prisma";

/**
 * Party access grants are the ONLY way an external party gains access.
 * Default is no access — a ClaimParty record alone grants nothing.
 */

export const ACCESS_SCOPES = [
  "contact_only",
  "upload_requested_documents",
  "view_shared_documents",
  "view_specific_claim_status",
  "receive_action_updates",
] as const;
export type AccessScope = (typeof ACCESS_SCOPES)[number];

export interface AccessCheck {
  allowed: boolean;
  scope: AccessScope | null;
  reason?: string;
}

/** Active (non-expired, non-revoked) grants for a party on a claim. */
export async function activeGrants(claimId: string, partyId: string) {
  const now = new Date();
  return prisma.partyAccessGrant.findMany({
    where: {
      claimId,
      partyId,
      revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
  });
}

/** Does the party have a grant covering the requested scope? Exact scope match required. */
export async function checkPartyAccess(claimId: string, partyId: string, requiredScope: AccessScope): Promise<AccessCheck> {
  const grants = await activeGrants(claimId, partyId);
  if (grants.length === 0) return { allowed: false, scope: null, reason: "no active access grant" };
  const scopes = new Set(grants.map((g) => g.scope));
  if (scopes.has(requiredScope)) return { allowed: true, scope: requiredScope };
  return { allowed: false, scope: null, reason: `missing scope: ${requiredScope}` };
}

export async function grantPartyAccess(opts: {
  claimId: string;
  partyId: string;
  accessType: "view" | "upload" | "communicate";
  scope: AccessScope;
  grantedBy: string;
  expiresAt?: Date | null;
}) {
  if (!ACCESS_SCOPES.includes(opts.scope)) {
    throw new Error(`scope must be one of ${ACCESS_SCOPES.join(", ")}`);
  }
  // One active grant per (claim, party, scope) — revoke-then-create semantics.
  await prisma.partyAccessGrant.updateMany({
    where: { claimId: opts.claimId, partyId: opts.partyId, scope: opts.scope, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return prisma.partyAccessGrant.create({
    data: {
      claimId: opts.claimId,
      partyId: opts.partyId,
      accessType: opts.accessType,
      scope: opts.scope,
      grantedBy: opts.grantedBy,
      expiresAt: opts.expiresAt ?? null,
    },
  });
}

export async function revokePartyAccess(grantId: string, claimId: string) {
  return prisma.partyAccessGrant.updateMany({
    where: { id: grantId, claimId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function listPartyGrants(claimId: string) {
  return prisma.partyAccessGrant.findMany({
    where: { claimId },
    orderBy: { createdAt: "desc" },
    include: { party: { select: { id: true, role: true, name: true, organization: true } } },
  });
}
