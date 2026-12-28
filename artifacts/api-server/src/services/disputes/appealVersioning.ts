import { prisma, Prisma } from "@workspace/db-prisma";

export const APPEAL_STATUSES = ["draft", "edited", "final", "submitted", "withdrawn"] as const;

const MAX_VERSION_ATTEMPTS = 3;

function versionKey(claimId: string, disputeId: string | null, version: number): string {
  return `${claimId}:${disputeId ?? "claim"}:${version}`;
}

/**
 * Creates the next appeal draft version atomically. The parent row
 * (ClaimDispute or Claim) is locked FOR UPDATE inside a serializable
 * transaction so concurrent saves cannot compute the same version number.
 * Bounded retries handle serialization failures and unique-key races.
 */
export async function createAppealDraft(opts: {
  claimId: string;
  disputeId?: string | null;
  content: string;
  createdBy?: "ai" | "user";
  sourceReferences?: object;
}): Promise<{ id: string; version: number }> {
  const disputeId = opts.disputeId ?? null;
  let lastErr: unknown;

  for (let attempt = 0; attempt < MAX_VERSION_ATTEMPTS; attempt++) {
    try {
      return await prisma.$transaction(
        async (tx) => {
          if (disputeId) {
            await tx.$queryRaw`
              SELECT id FROM "ClaimDispute"
              WHERE id = ${disputeId} AND "claimId" = ${opts.claimId}
              FOR UPDATE
            `;
          } else {
            await tx.$queryRaw`
              SELECT id FROM "Claim" WHERE id = ${opts.claimId} FOR UPDATE
            `;
          }

          const last = await tx.appealDraft.findFirst({
            where: { claimId: opts.claimId, disputeId },
            orderBy: { version: "desc" },
            select: { version: true },
          });
          const version = (last?.version ?? 0) + 1;
          const draft = await tx.appealDraft.create({
            data: {
              claimId: opts.claimId,
              disputeId,
              version,
              versionKey: versionKey(opts.claimId, disputeId, version),
              content: opts.content.slice(0, 50000),
              createdBy: opts.createdBy ?? "user",
              sourceReferences: (opts.sourceReferences ?? {}) as object,
              status: opts.createdBy === "ai" ? "draft" : "edited",
            },
          });
          return { id: draft.id, version };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (err) {
      lastErr = err;
      const code = (err as { code?: string })?.code;
      if (code !== "P2034" && code !== "P2002") throw err;
    }
  }
  throw lastErr;
}

export async function listAppealDrafts(claimId: string, disputeId?: string) {
  return prisma.appealDraft.findMany({
    where: { claimId, disputeId: disputeId ?? null },
    orderBy: { version: "desc" },
  });
}

export async function getAppealDraft(draftId: string, claimId: string) {
  return prisma.appealDraft.findFirst({ where: { id: draftId, claimId } });
}

/**
 * Editing an appeal NEVER modifies an existing version — it creates the next
 * version with the new content, preserving full history.
 */
export async function updateAppealDraft(draftId: string, claimId: string, content: string) {
  const existing = await getAppealDraft(draftId, claimId);
  if (!existing) return null;
  const created = await createAppealDraft({
    claimId,
    disputeId: existing.disputeId,
    content,
    createdBy: "user",
    sourceReferences: (existing.sourceReferences ?? {}) as object,
  });
  return getAppealDraft(created.id, claimId);
}
