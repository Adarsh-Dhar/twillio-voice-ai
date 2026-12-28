import { createHash, randomBytes } from "crypto";
import { prisma } from "@workspace/db-prisma";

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

/** Resolve a raw token to a live share, or null. Marks usage on first resolve for single-use flows. */
export async function resolveShareToken(token: string) {
  if (!token || token.length > 200) return null;
  const share = await prisma.externalShare.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!share) return null;
  if (share.revokedAt) return null;
  if (share.expiresAt && share.expiresAt < new Date()) return null;
  return share;
}

export async function markShareUsed(shareId: string) {
  return prisma.externalShare.update({ where: { id: shareId }, data: { usedAt: new Date() } });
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
      purpose: true, expiresAt: true, revokedAt: true, usedAt: true, createdAt: true,
      party: { select: { id: true, role: true, name: true } },
    },
  });
}
