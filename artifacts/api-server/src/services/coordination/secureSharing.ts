import { createHash, randomBytes } from "crypto";
import { prisma, Prisma } from "@workspace/db-prisma";

/**
 * Secure external sharing. Raw tokens are high-entropy random strings shown
 * ONCE; only their SHA-256 hash is stored. A share link grants access to a
 * single resource with a single permission — never the claim workspace.
 */

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateShareToken(): { token: string; tokenHash: string } {
  const token = `sh_${randomBytes(32).toString("base64url")}`;
  return { token, tokenHash: hashToken(token) };
}

export interface CreateShareInput {
  claimId: string;
  partyId?: string | null;
  resourceType: "document_request" | "document" | "claim_status";
  resourceId: string;
  permissions?: "upload" | "view" | "upload+view";
  purpose?: string | null;
  expiresInHours?: number;
  createdBy?: string;
}

export async function createExternalShare(input: CreateShareInput) {
  const { token, tokenHash } = generateShareToken();
  const expiresAt = input.expiresInHours
    ? new Date(Date.now() + input.expiresInHours * 3600_000)
    : new Date(Date.now() + 72 * 3600_000); // default 72h
  const share = await prisma.externalShare.create({
    data: {
      claimId: input.claimId,
      partyId: input.partyId ?? null,
      tokenHash,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      permissions: input.permissions ?? "upload",
      purpose: input.purpose ?? null,
      expiresAt,
    },
  });
  return { share, token, url: `/share/${token}` };
}

/** Resolve a raw token to a live share, or null. */
export async function resolveShareToken(token: string) {
  if (!token || token.length > 200) return null;
  const share = await prisma.externalShare.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!share) return null;
  if (share.revokedAt) return null;
  if (share.expiresAt && share.expiresAt < new Date()) return null;
  // Single-use upload shares are exhausted once claimed.
  if (share.permissions.includes("upload") && share.useCount >= share.maxUses) return null;
  return share;
}

/**
 * Atomically claim one use of a share inside a transaction. Returns true only
 * for the caller that wins the race — concurrent uploads cannot both pass.
 * Must be called inside prisma.$transaction; rolls back with the transaction
 * if upload validation or fulfilment fails.
 */
export async function claimShareUse(
  tx: Prisma.TransactionClient,
  shareId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    UPDATE "ExternalShare"
    SET "useCount" = "useCount" + 1, "claimedAt" = now()
    WHERE id = ${shareId}
      AND "revokedAt" IS NULL
      AND "useCount" < "maxUses"
    RETURNING id
  `;
  return rows.length > 0;
}

export async function revokeShare(shareId: string, claimId: string) {
  return prisma.externalShare.updateMany({
    where: { id: shareId, claimId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function listShares(claimId: string) {
  return prisma.externalShare.findMany({
    where: { claimId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true, resourceType: true, resourceId: true, permissions: true,
      purpose: true, expiresAt: true, revokedAt: true, usedAt: true,
      maxUses: true, useCount: true, claimedAt: true, createdAt: true,
      party: { select: { id: true, role: true, name: true } },
    },
  });
}
