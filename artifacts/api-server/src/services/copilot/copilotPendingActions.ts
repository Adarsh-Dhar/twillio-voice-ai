import { createHash } from "crypto";
import { prisma } from "@workspace/db-prisma";
import {
  CONSEQUENTIAL_TOOLS,
  describeConsequentialAction,
  isClaimTool,
  validateConsequentialToolArgs,
  type ClaimToolName,
} from "./claimTools";
import { buildClaimContext } from "./claimContext";
import { executeClaimTool, type ToolResult } from "./claimToolExecutor";
import { recordClaimEvent } from "../events/claimEvents";

/**
 * Approval gate for consequential copilot tools. The model loop can only
 * PREPARE these actions; a human owner must approve them before anything
 * external (calls, share links, scheduled follow-ups) happens.
 */

export const PENDING_ACTION_TTL_MINUTES = 15;

export type PendingActionStatus =
  | "pending" | "approved" | "executing" | "executed"
  | "rejected" | "expired" | "failed" | "needs_reconciliation";

export class PendingActionError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function stableArgs(args: Record<string, unknown>): string {
  const keys = Object.keys(args).sort();
  return JSON.stringify(keys.map((k) => [k, args[k]]));
}

function idempotencyKeyFor(conversationId: string, tool: string, args: Record<string, unknown>): string {
  const hash = createHash("sha256").update(`${conversationId}|${tool}|${stableArgs(args)}`).digest("hex").slice(0, 24);
  return `copilot-pending:${conversationId}:${tool}:${hash}`;
}

async function partyLabel(claimId: string, args: Record<string, unknown>): Promise<string | null> {
  const partyId = typeof args.partyId === "string" ? args.partyId : null;
  if (!partyId) {
    // Default target mirrors placeFollowUpCall resolution: insurer/TPA first.
    const fallback = await prisma.claimParty.findFirst({
      where: { claimId, role: { in: ["insurer", "tpa"] } },
      orderBy: { createdAt: "asc" },
      select: { name: true, role: true },
    });
    return fallback ? `${fallback.role}: ${fallback.name}` : null;
  }
  const party = await prisma.claimParty.findFirst({
    where: { id: partyId, claimId },
    select: { name: true, role: true },
  });
  return party ? `${party.role}: ${party.name}` : null;
}

/** Creates a pending approval record. Returns the existing live one on dedupe. */
export async function createCopilotPendingAction(input: {
  ownerId: string;
  claimId: string;
  conversationId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  expiresInMinutes?: number;
}) {
  if (!isClaimTool(input.toolName) || !CONSEQUENTIAL_TOOLS.has(input.toolName)) {
    throw new PendingActionError(`Tool ${input.toolName} does not require approval`, 400);
  }
  const tool = input.toolName as ClaimToolName;

  const conversation = await prisma.claimCopilotConversation.findFirst({
    where: { id: input.conversationId, claimId: input.claimId, ownerId: input.ownerId },
    select: { id: true },
  });
  if (!conversation) throw new PendingActionError("Conversation not found", 404);

  const validated = validateConsequentialToolArgs(tool, input.arguments ?? {});
  if (!validated.ok || !validated.args) {
    throw new PendingActionError(validated.error ?? "Invalid arguments", 400);
  }
  const args = validated.args;

  // Validate referenced party belongs to this claim.
  if (typeof args.partyId === "string") {
    const party = await prisma.claimParty.findFirst({
      where: { id: args.partyId, claimId: input.claimId },
      select: { id: true },
    });
    if (!party) throw new PendingActionError("Party not found on this claim", 404);
  }

  const baseKey = idempotencyKeyFor(input.conversationId, tool, args);
  const existing = await prisma.claimCopilotPendingAction.findUnique({ where: { idempotencyKey: baseKey } });
  if (existing && ["pending", "approved", "executing"].includes(existing.status)) {
    return existing;
  }

  // A decided action with the same arguments gets a fresh key suffix so an
  // intentional repeat is still possible without colliding on the unique index.
  let idempotencyKey = baseKey;
  if (existing) {
    for (let i = 2; i < 50; i++) {
      const candidate = `${baseKey}:r${i}`;
      const clash = await prisma.claimCopilotPendingAction.findUnique({ where: { idempotencyKey: candidate } });
      if (!clash) { idempotencyKey = candidate; break; }
    }
  }

  const label = await partyLabel(input.claimId, args);
  const { title, description } = describeConsequentialAction(tool, args, label);
  const expiresAt = new Date(Date.now() + (input.expiresInMinutes ?? PENDING_ACTION_TTL_MINUTES) * 60_000);

  const pending = await prisma.claimCopilotPendingAction.create({
    data: {
      ownerId: input.ownerId,
      claimId: input.claimId,
      conversationId: input.conversationId,
      toolName: tool,
      arguments: args as object,
      title: title.slice(0, 300),
      description,
      idempotencyKey,
      expiresAt,
    },
  });

  await recordClaimEvent({
    claimId: input.claimId,
    type: "system",
    summary: `Copilot action awaiting approval: ${pending.title}`,
    data: { source: "copilot", pendingActionId: pending.id, toolName: tool },
  }).catch(() => {});

  return pending;
}

export async function listPendingActions(opts: {
  ownerId: string;
  claimId: string;
  conversationId: string;
  includeDecided?: boolean;
}) {
  // Lazily expire stale pending rows so they never look actionable.
  await prisma.claimCopilotPendingAction.updateMany({
    where: {
      ownerId: opts.ownerId,
      claimId: opts.claimId,
      conversationId: opts.conversationId,
      status: "pending",
      expiresAt: { lte: new Date() },
    },
    data: { status: "expired", completedAt: new Date() },
  });
  const where: Record<string, unknown> = {
    ownerId: opts.ownerId,
    claimId: opts.claimId,
    conversationId: opts.conversationId,
  };
  if (!opts.includeDecided) {
    where.status = { in: ["pending", "approved", "executing"] };
    where.expiresAt = { gt: new Date() };
  } else {
    where.OR = [
      { status: { in: ["pending", "approved", "executing"] } },
      { updatedAt: { gte: new Date(Date.now() - 24 * 3600_000) } },
    ];
  }
  return prisma.claimCopilotPendingAction.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 50,
  });
}

async function ownedPendingAction(ownerId: string, claimId: string, conversationId: string, actionId: string) {
  return prisma.claimCopilotPendingAction.findFirst({
    where: { id: actionId, ownerId, claimId, conversationId },
  });
}

/** Marks still-pending expired rows so they stop showing as actionable. */
async function expireIfNeeded(action: { id: string; status: string; expiresAt: Date }) {
  if (action.status === "pending" && action.expiresAt <= new Date()) {
    await prisma.claimCopilotPendingAction.updateMany({
      where: { id: action.id, status: "pending" },
      data: { status: "expired", completedAt: new Date() },
    });
    return true;
  }
  return false;
}

/**
 * Executes an approved pending action exactly once. The pending → executing
 * transition is a conditional update, so concurrent approvals cannot both win.
 */
export async function approveCopilotPendingAction(opts: {
  ownerId: string;
  claimId: string;
  conversationId: string;
  actionId: string;
}): Promise<{ action: Record<string, unknown>; result?: ToolResult }> {
  const action = await ownedPendingAction(opts.ownerId, opts.claimId, opts.conversationId, opts.actionId);
  if (!action) throw new PendingActionError("Pending action not found", 404);

  if (action.status === "executed") {
    return { action: action as unknown as Record<string, unknown>, result: (action.result as ToolResult | null) ?? undefined };
  }
  if (await expireIfNeeded(action)) {
    throw new PendingActionError("This action expired before approval", 410);
  }
  if (action.status !== "pending") {
    throw new PendingActionError(`Action is already ${action.status}`, 409);
  }

  // Atomic claim: only one approver can move pending → executing.
  const claimed = await prisma.claimCopilotPendingAction.updateMany({
    where: { id: action.id, status: "pending", expiresAt: { gt: new Date() } },
    data: {
      status: "executing",
      approvedAt: new Date(),
      approvedBy: opts.ownerId,
      startedAt: new Date(),
    },
  });
  if (claimed.count !== 1) {
    const fresh = await prisma.claimCopilotPendingAction.findUnique({ where: { id: action.id } });
    throw new PendingActionError(`Action is already ${fresh?.status ?? "being processed"}`, 409);
  }

  const finish = async (data: Record<string, unknown>) =>
    prisma.claimCopilotPendingAction.update({ where: { id: action.id }, data });

  try {
    const ctx = await buildClaimContext(opts.ownerId, opts.claimId);
    if (!ctx) throw new PendingActionError("Claim not found", 404);

    const tool = action.toolName as ClaimToolName;
    const validated = validateConsequentialToolArgs(tool, (action.arguments ?? {}) as Record<string, unknown>);
    if (!validated.ok || !validated.args) {
      await finish({ status: "failed", error: validated.error ?? "Invalid stored arguments", completedAt: new Date() });
      throw new PendingActionError(validated.error ?? "Invalid stored arguments", 400);
    }

    const result = await executeClaimTool(tool, validated.args, ctx, opts.ownerId, {
      pendingActionId: action.id,
    });

    const ambiguous = !result.ok && isAmbiguousProviderError(result.error);
    await finish({
      status: result.ok ? "executed" : ambiguous ? "needs_reconciliation" : "failed",
      result: { ok: result.ok, data: result.data ?? null, error: result.error ?? null } as object,
      error: result.ok ? null : (result.error ?? "tool failed").slice(0, 4000),
      completedAt: new Date(),
    });
    await recordClaimEvent({
      claimId: opts.claimId,
      type: "system",
      summary: result.ok
        ? `Approved copilot action completed: ${action.title}`
        : `Approved copilot action failed: ${action.title}`,
      data: { source: "copilot", pendingActionId: action.id, toolName: tool, ok: result.ok },
    }).catch(() => {});

    const fresh = await prisma.claimCopilotPendingAction.findUnique({ where: { id: action.id } });
    return { action: (fresh ?? action) as unknown as Record<string, unknown>, result };
  } catch (err) {
    if (err instanceof PendingActionError) throw err;
    await finish({
      status: "needs_reconciliation",
      error: (err instanceof Error ? err.message : "execution failed").slice(0, 4000),
      completedAt: new Date(),
    }).catch(() => {});
    throw err;
  }
}

/** Errors where the external provider may have accepted the request anyway. */
function isAmbiguousProviderError(error?: string): boolean {
  if (!error) return false;
  return /timeout|timed out|network|fetch failed|econnreset|econnrefused|socket hang up|aborted/i.test(error);
}

export async function rejectCopilotPendingAction(opts: {
  ownerId: string;
  claimId: string;
  conversationId: string;
  actionId: string;
}) {
  const action = await ownedPendingAction(opts.ownerId, opts.claimId, opts.conversationId, opts.actionId);
  if (!action) throw new PendingActionError("Pending action not found", 404);
  if (action.status === "executed") throw new PendingActionError("Action already executed", 409);
  if (await expireIfNeeded(action)) throw new PendingActionError("This action expired", 410);

  const updated = await prisma.claimCopilotPendingAction.updateMany({
    where: { id: action.id, status: { in: ["pending", "approved"] } },
    data: { status: "rejected", completedAt: new Date() },
  });
  if (updated.count === 0) {
    const fresh = await prisma.claimCopilotPendingAction.findUnique({ where: { id: action.id } });
    throw new PendingActionError(`Action is already ${fresh?.status ?? "processed"}`, 409);
  }
  await recordClaimEvent({
    claimId: opts.claimId,
    type: "system",
    summary: `Copilot action rejected: ${action.title}`,
    data: { source: "copilot", pendingActionId: action.id, toolName: action.toolName },
  }).catch(() => {});
  return prisma.claimCopilotPendingAction.findUnique({ where: { id: action.id } });
}
