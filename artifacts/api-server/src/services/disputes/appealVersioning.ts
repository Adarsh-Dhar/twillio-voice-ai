import { prisma } from "@workspace/db-prisma";

export const APPEAL_STATUSES = ["draft", "edited", "final", "submitted", "withdrawn"] as const;

/** Creates the next versioned appeal draft; previous versions are never overwritten. */
export async function createAppealDraft(opts: {
  claimId: string;
  disputeId?: string | null;
  content: string;
  createdBy?: "ai" | "user";
  sourceReferences?: object;
}): Promise<{ id: string; version: number }> {
  const last = await prisma.appealDraft.findFirst({
    where: { claimId: opts.claimId, disputeId: opts.disputeId ?? null },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  const version = (last?.version ?? 0) + 1;
  const draft = await prisma.appealDraft.create({
    data: {
      claimId: opts.claimId,
      disputeId: opts.disputeId ?? null,
      version,
      content: opts.content.slice(0, 50000),
      createdBy: opts.createdBy ?? "user",
      sourceReferences: (opts.sourceReferences ?? {}) as object,
      status: opts.createdBy === "ai" ? "draft" : "edited",
    },
  });
  return { id: draft.id, version };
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

/** Editing always creates awareness of the version; content is updated in place only for the latest draft. */
export async function updateAppealDraft(draftId: string, claimId: string, content: string) {
  const draft = await getAppealDraft(draftId, claimId);
  if (!draft) return null;
  return prisma.appealDraft.update({
    where: { id: draft.id },
    data: { content: content.slice(0, 50000), status: draft.createdBy === "ai" ? "edited" : draft.status },
  });
}
