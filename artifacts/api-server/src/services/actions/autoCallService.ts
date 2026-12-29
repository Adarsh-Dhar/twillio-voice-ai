import { prisma, Prisma } from "@workspace/db-prisma";
import { logger } from "../../lib/logger";
import { dialContact } from "../twilioCall";
import { resolveCallTarget } from "../parties/partyResolution";
import { recordCallStatus } from "../callStatus";
import { isQuietHours } from "../quietHours";

/**
 * Automatic follow-up calls. Every dial goes through the same guards as a
 * user-placed call: the party must allow communication, the number must be in
 * TWILIO_ALLOWED_NUMBERS, and per-action / per-claim budgets plus the owner's
 * quiet hours are enforced here. Calls are recorded as claim events so the
 * timeline and the budget counters share one source of truth.
 */

export type AutoCallSource = "auto_reminder" | "copilot" | "coordination";

export interface PlaceCallResult {
  ok: boolean;
  sid?: string;
  reason?: string;
}

const num = (env: string | undefined, fallback: number) => {
  const n = Number(env);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** Kill switch: CLAIM_AUTO_CALLS_ENABLED=false disables every automatic dial. */
export function autoCallsEnabled(): boolean {
  if (process.env.CLAIM_AUTO_CALLS_ENABLED === "false") return false;
  // Never auto-dial from the test suite unless a test explicitly opts in.
  if ((process.env.VITEST === "true" || process.env.NODE_ENV === "test") && process.env.CLAIM_AUTO_CALLS_IN_TESTS !== "true") {
    return false;
  }
  return true;
}

function startOfDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/** Counts recorded automatic call attempts. `actionId` narrows to one action. */
export async function countAutoCalls(claimId: string, opts: { actionId?: string; since?: Date } = {}): Promise<number> {
  const since = opts.since ?? null;
  const rows = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT COUNT(*)::bigint AS n
    FROM "ClaimEvent"
    WHERE "claimId" = ${claimId}
      AND "type" = 'system'
      AND "data"->>'kind' = 'auto_call'
      AND (${since}::timestamptz IS NULL OR ("data"->>'at')::timestamptz >= ${since})
      ${opts.actionId ? Prisma.sql`AND "data"->>'actionId' = ${opts.actionId}` : Prisma.empty}
  `;
  return Number(rows[0]?.n ?? 0);
}

async function recordAutoCallEvent(input: {
  claimId: string;
  ownerId: string;
  actionId?: string | null;
  partyId?: string | null;
  partyLabel?: string | null;
  sid: string;
  source: AutoCallSource;
  at: Date;
}): Promise<void> {
  await prisma.claimEvent.create({
    data: {
      claimId: input.claimId,
      type: "system",
      summary: `Follow-up call placed${input.partyLabel ? ` to ${input.partyLabel}` : ""}`,
      data: {
        kind: "auto_call",
        source: input.source,
        actionId: input.actionId ?? null,
        partyId: input.partyId ?? null,
        sid: input.sid,
        at: input.at.toISOString(),
      } as object,
    },
  }).catch((err) => logger.error({ err, claimId: input.claimId }, "failed to record auto call event"));
}

/** Picks the dial target: explicit party, the action's responsible party, or the insurer/TPA. */
async function resolvePartyId(claimId: string, partyId?: string | null, actionId?: string | null): Promise<string | null> {
  if (partyId) return partyId;
  if (actionId) {
    const action = await prisma.claimAction.findFirst({
      where: { id: actionId, claimId },
      select: { responsiblePartyId: true },
    });
    if (action?.responsiblePartyId) return action.responsiblePartyId;
  }
  const fallback = await prisma.claimParty.findFirst({
    where: { claimId, role: { in: ["insurer", "tpa"] }, communicationAllowed: true },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  return fallback?.id ?? null;
}

/**
 * Places an automatic follow-up call if every guard passes. Returns a reason
 * instead of throwing for expected skips (disabled, limits, quiet hours, no
 * callable party); unexpected dial failures are also returned, not thrown.
 */
export async function placeFollowUpCall(input: {
  claimId: string;
  ownerId: string;
  actionId?: string | null;
  partyId?: string | null;
  source: AutoCallSource;
  ivr?: string;
  language?: string;
  now?: Date;
}): Promise<PlaceCallResult> {
  const now = input.now ?? new Date();
  if (!autoCallsEnabled()) return { ok: false, reason: "auto calls disabled" };

  const maxPerClaim = num(process.env.CLAIM_AUTO_CALL_MAX_PER_CLAIM_PER_DAY, 5);
  const maxPerAction = num(process.env.CLAIM_AUTO_CALL_MAX_PER_ACTION, 3);

  const [claimCalls, actionCalls] = await Promise.all([
    countAutoCalls(input.claimId, { since: startOfDay(now) }),
    input.actionId ? countAutoCalls(input.claimId, { actionId: input.actionId }) : Promise.resolve(0),
  ]);
  if (claimCalls >= maxPerClaim) return { ok: false, reason: "daily call limit reached for this claim" };
  if (input.actionId && actionCalls >= maxPerAction) return { ok: false, reason: "call limit reached for this action" };

  const partyId = await resolvePartyId(input.claimId, input.partyId, input.actionId);
  if (!partyId) return { ok: false, reason: "no callable party on this claim" };

  const resolved = await resolveCallTarget(input.claimId, input.ownerId, partyId);
  if (resolved.error || !resolved.target) return { ok: false, reason: resolved.error ?? "party not callable" };

  const owner = await prisma.account.findUnique({
    where: { id: input.ownerId },
    select: { timezone: true, quietHoursStart: true, quietHoursEnd: true },
  });
  if (owner && isQuietHours(owner, now)) return { ok: false, reason: "owner quiet hours" };

  const party = await prisma.claimParty.findFirst({
    where: { id: partyId, claimId: input.claimId },
    select: { name: true, role: true },
  });
  const partyLabel = party ? `${party.role}: ${party.name}` : null;

  let sid: string;
  try {
    sid = await dialContact(input.ownerId, resolved.target.contactId, resolved.target.phone, input.claimId, {
      ivr: input.ivr,
      language: input.language,
      partyId: resolved.target.partyId,
    });
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "dial failed" };
  }

  await recordCallStatus(input.claimId, sid, "queued").catch((err) =>
    logger.error({ err, sid }, "auto call placed but not recorded"),
  );
  await recordAutoCallEvent({
    claimId: input.claimId,
    ownerId: input.ownerId,
    actionId: input.actionId ?? null,
    partyId: resolved.target.partyId,
    partyLabel,
    sid,
    source: input.source,
    at: now,
  });
  return { ok: true, sid };
}
