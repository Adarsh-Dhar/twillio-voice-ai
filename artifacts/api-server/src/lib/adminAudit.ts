import { prisma, Prisma } from "@workspace/db-prisma";

type DbClient = Prisma.TransactionClient | typeof prisma;

/**
 * Marks an audit-write failure inside a mutation transaction so routes can
 * tell it apart from client-input validation errors (400) and report it as
 * the server error it is (500) — the transaction still rolls back either way.
 */
export class AdminAuditError extends Error {
  readonly cause: unknown;
  constructor(cause: unknown) {
    super(`admin audit write failed: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "AdminAuditError";
    this.cause = cause;
  }
}

/**
 * Platform-admin audit trail. Every privileged mutation (integration config,
 * benchmark approval, template publication, insurer changes) records who did
 * what and when. Never stores secrets — callers pass non-secret detail only.
 *
 * Pass the active transaction client so the audit entry commits atomically
 * with the mutation it describes — an audit failure rolls the mutation back
 * rather than leaving an unaudited privileged change.
 */
export async function recordAdminAudit(
  opts: {
    actorId: string;
    action: string;
    targetType?: string | null;
    targetId?: string | null;
    detail?: Record<string, unknown>;
  },
  db: DbClient = prisma,
) {
  const client = db as typeof prisma;
  return client.adminAuditEvent.create({
    data: {
      actorId: opts.actorId,
      action: opts.action.slice(0, 200),
      targetType: opts.targetType ?? null,
      targetId: opts.targetId ?? null,
      detail: (opts.detail ?? undefined) as object | undefined,
    },
  });
}
