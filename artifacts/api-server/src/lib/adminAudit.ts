import { prisma } from "@workspace/db-prisma";

/**
 * Platform-admin audit trail. Every privileged mutation (integration config,
 * benchmark approval, template publication, insurer changes) records who did
 * what and when. Never stores secrets — callers pass non-secret detail only.
 */
export async function recordAdminAudit(opts: {
  actorId: string;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  detail?: Record<string, unknown>;
}) {
  return prisma.adminAuditEvent.create({
    data: {
      actorId: opts.actorId,
      action: opts.action.slice(0, 200),
      targetType: opts.targetType ?? null,
      targetId: opts.targetId ?? null,
      detail: (opts.detail ?? undefined) as object | undefined,
    },
  });
}
