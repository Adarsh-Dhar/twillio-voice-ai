import { createHash } from "crypto";
import { prisma } from "@workspace/db-prisma";

/** Deterministic dedupe key so repeated AI analysis never duplicates an action. */
export function buildActionDedupeKey(parts: {
  claimId: string;
  category: string;
  title: string;
  sourceType?: string;
  sourceId?: string;
}): string {
  const normalized = parts.title.trim().toLowerCase().replace(/\s+/g, " ");
  const hash = createHash("sha1")
    .update([parts.claimId, parts.category, normalized, parts.sourceType ?? "", parts.sourceId ?? ""].join("|"))
    .digest("hex")
    .slice(0, 16);
  return `action:${hash}`;
}

export async function findDuplicateAction(claimId: string, dedupeKey: string) {
  return prisma.claimAction.findFirst({ where: { claimId, dedupeKey } });
}
