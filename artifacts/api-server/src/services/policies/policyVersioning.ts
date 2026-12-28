import { prisma } from "@workspace/db-prisma";
import { recordClaimEvent } from "../events/claimEvents";

export interface PolicyVersionSummary {
  id: string;
  versionNumber: number;
  versionStatus: string;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  documentId: string | null;
  createdAt: Date;
  ruleCount: number;
}

/** Get (or create) the current PolicyVersion for a policy. */
export async function ensureCurrentVersion(policyId: string, documentId?: string | null) {
  const current = await prisma.policyVersion.findFirst({
    where: { policyId, versionStatus: "current" },
    orderBy: { versionNumber: "desc" },
  });
  if (current) {
    if (documentId && current.documentId !== documentId) {
      return prisma.policyVersion.update({ where: { id: current.id }, data: { documentId } });
    }
    return current;
  }
  const latest = await prisma.policyVersion.findFirst({
    where: { policyId },
    orderBy: { versionNumber: "desc" },
    select: { versionNumber: true, id: true },
  });
  const versionNumber = (latest?.versionNumber ?? 0) + 1;
  return prisma.policyVersion.create({
    data: {
      policyId,
      versionNumber,
      documentId: documentId ?? null,
      versionStatus: "current",
      supersedesVersionId: latest?.id ?? null,
    },
  });
}

/**
 * Create a NEW version when a renewal/amendment document arrives.
 * Marks the previous current version as superseded.
 */
export async function createNewVersion(opts: {
  policyId: string;
  documentId?: string | null;
  effectiveFrom?: Date | null;
  effectiveTo?: Date | null;
}) {
  const current = await prisma.policyVersion.findFirst({
    where: { policyId: opts.policyId, versionStatus: "current" },
  });
  const latest = await prisma.policyVersion.findFirst({
    where: { policyId: opts.policyId },
    orderBy: { versionNumber: "desc" },
  });
  const versionNumber = (latest?.versionNumber ?? 0) + 1;

  const version = await prisma.$transaction(async (tx) => {
    if (current) {
      await tx.policyVersion.update({
        where: { id: current.id },
        data: { versionStatus: "superseded", effectiveTo: opts.effectiveFrom ?? current.effectiveTo },
      });
    }
    return tx.policyVersion.create({
      data: {
        policyId: opts.policyId,
        versionNumber,
        documentId: opts.documentId ?? null,
        effectiveFrom: opts.effectiveFrom ?? null,
        effectiveTo: opts.effectiveTo ?? null,
        versionStatus: "current",
        supersedesVersionId: current?.id ?? latest?.id ?? null,
      },
    });
  });
  return version;
}

export async function listVersions(policyId: string) {
  const versions = await prisma.policyVersion.findMany({
    where: { policyId },
    orderBy: { versionNumber: "desc" },
    include: { _count: { select: { coverageRules: true } } },
  });
  return versions.map((v) => ({
    id: v.id,
    versionNumber: v.versionNumber,
    versionStatus: v.versionStatus,
    effectiveFrom: v.effectiveFrom,
    effectiveTo: v.effectiveTo,
    documentId: v.documentId,
    createdAt: v.createdAt,
    ruleCount: v._count.coverageRules,
  }));
}

/** Resolve which version applies to a claim date (defaults to now). */
export async function versionForDate(policyId: string, at: Date = new Date()) {
  const versions = await prisma.policyVersion.findMany({
    where: { policyId },
    orderBy: { versionNumber: "desc" },
  });
  const applicable = versions.find((v) => {
    const from = v.effectiveFrom?.getTime() ?? -Infinity;
    const to = v.effectiveTo?.getTime() ?? Infinity;
    return at.getTime() >= from && at.getTime() <= to;
  });
  return applicable ?? versions.find((v) => v.versionStatus === "current") ?? null;
}

/** Record a versioned event on every claim linked to the policy. */
export async function recordPolicyVersionEvent(policyId: string, summary: string, data: Record<string, unknown>) {
  const claims = await prisma.claim.findMany({ where: { policyId }, select: { id: true } });
  await Promise.all(claims.map((c) =>
    recordClaimEvent({ claimId: c.id, type: "policy_updated", summary, data }).catch(() => {}),
  ));
}
