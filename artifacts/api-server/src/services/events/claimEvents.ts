import { prisma, Prisma } from "@workspace/db-prisma";

export type ClaimEventType =
  | "created" | "edit" | "analysis" | "update"
  | "document_uploaded" | "evidence_verified" | "policy_updated"
  | "readiness_assessed" | "coverage_evaluated" | "workflow" | "system";

/** Single entry point for claim history. Every claim mutation should record an event. */
export async function recordClaimEvent(opts: {
  claimId: string;
  type: ClaimEventType | string;
  summary: string;
  data?: Record<string, unknown>;
}, client?: Prisma.TransactionClient) {
  const db = (client ?? prisma) as typeof prisma;
  return db.claimEvent.create({
    data: {
      claimId: opts.claimId,
      type: opts.type,
      summary: opts.summary.slice(0, 500),
      data: opts.data ? (opts.data as object) : undefined,
    },
  });
}
