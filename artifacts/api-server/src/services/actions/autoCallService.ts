import { prisma, Prisma } from "@workspace/db-prisma";
import { logger } from "../../lib/logger";
import { dialContact } from "../twilioCall";
import { resolveCallTarget } from "../parties/partyResolution";
import { recordCallStatus } from "../callStatus";
import { isQuietHours } from "../quietHours";
import { recordClaimEvent } from "../events/claimEvents";

/**
 * Automatic follow-up calls, built on durable ClaimAutoCallAttempt rows.
 *
 * Flow: reserve (atomic budget check + row insert in ONE transaction) →
 * initiate (Twilio dial AFTER commit) → queued/failed/unknown.
 *
 * The attempt table — not claim timeline events — is the budget source of
 * truth, so concurrent requests cannot both pass the daily limit, and a crash
 * between reservation and dial leaves a reconcilable row instead of losing
 * or double-placing a call.
 */

export type AutoCallSource = "auto_reminder" | "copilot" | "coordination";

export interface PlaceCallResult {
  ok: boolean;
  sid?: string;
  reason?: string;
  attemptId?: string;
}

const num = (env: string | undefined, fallback: number) => {
  const n = Number(env);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** Kill switch: automatic dialing is OPT-IN — CLAIM_AUTO_CALLS_ENABLED must be exactly "true". */
export function autoCallsEnabled(): boolean {
  if (process.env.CLAIM_AUTO_CALLS_ENABLED !== "true") return false;
  // Never auto-dial from the test suite unless a test explicitly opts in.
  if ((process.env.VITEST === "true" || process.env.NODE_ENV === "test") && process.env.CLAIM_AUTO_CALLS_IN_TESTS !== "true") {
    return false;
  }
  return true;
}

function startOfDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/** Attempts that consumed call budget (everything except never-dialed skips). */
const BUDGET_STATUSES = ["reserved", "initiating", "queued", "failed", "unknown"] as const;

/** Counts recorded automatic call attempts. `actionId` narrows to one action. */
export async function countAutoCalls(claimId: string, opts: { actionId?: string; since?: Date } = {}): Promise<number> {
  const since = opts.since ?? null;
  const rows = await prisma.claimAutoCallAttempt.count({
    where: {
      claimId,
      status: { in: [...BUDGET_STATUSES] },
      ...(opts.actionId ? { actionId: opts.actionId } : {}),
      ...(since ? { requestedAt: { gte: since } } : {}),
    },
  });
  return rows;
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

interface ReserveInput {
  claimId: string;
  ownerId: string;
  actionId?: string | null;
  partyId: string | null;
  source: AutoCallSource;
  idempotencyKey: string;
  now?: Date;
}

type ReserveResult =
  | { kind: "duplicate"; attempt: { id: string; status: string; providerSid: string | null } }
  | { kind: "reserved"; attemptId: string }
  | { kind: "rejected"; reason: string };

/**
 * Atomically reserves call budget and creates the durable attempt.
 * The Claim row lock serializes concurrent reservations for the same claim.
 */
async function reserveAutoCallAttempt(input: ReserveInput): Promise<ReserveResult> {
  const now = input.now ?? new Date();
  const maxPerClaim = num(process.env.CLAIM_AUTO_CALL_MAX_PER_CLAIM_PER_DAY, 5);
  const maxPerAction = num(process.env.CLAIM_AUTO_CALL_MAX_PER_ACTION, 3);

  return prisma.$transaction(async (tx) => {
    // Serialize budget checks per claim.
    await tx.$queryRaw`SELECT id FROM "Claim" WHERE id = ${input.claimId} FOR UPDATE`;

    const existing = await tx.claimAutoCallAttempt.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      select: { id: true, status: true, providerSid: true },
    });
    if (existing) return { kind: "duplicate", attempt: existing } as ReserveResult;

    const [claimCalls, actionCalls] = await Promise.all([
      tx.claimAutoCallAttempt.count({
        where: {
          claimId: input.claimId,
          status: { in: [...BUDGET_STATUSES] },
          requestedAt: { gte: startOfDay(now) },
        },
      }),
      input.actionId
        ? tx.claimAutoCallAttempt.count({
            where: { claimId: input.claimId, actionId: input.actionId, status: { in: [...BUDGET_STATUSES] } },
          })
        : Promise.resolve(0),
    ]);

    let skipReason: string | null = null;
    if (claimCalls >= maxPerClaim) skipReason = "daily call limit reached for this claim";
    else if (input.actionId && actionCalls >= maxPerAction) skipReason = "call limit reached for this action";

    const attempt = await tx.claimAutoCallAttempt.create({
      data: {
        claimId: input.claimId,
        ownerId: input.ownerId,
        actionId: input.actionId ?? null,
        partyId: input.partyId,
        source: input.source,
        idempotencyKey: input.idempotencyKey,
        status: skipReason ? "skipped" : "reserved",
        requestedAt: now,
        lastError: skipReason,
      },
    });

    await tx.claimEvent.create({
      data: {
        claimId: input.claimId,
        type: "system",
        summary: skipReason ? `Auto call skipped: ${skipReason}` : "Auto call attempt reserved",
        data: {
          kind: "auto_call",
          source: input.source,
          actionId: input.actionId ?? null,
          partyId: input.partyId,
          attemptId: attempt.id,
          at: now.toISOString(),
        } as object,
      },
    });

    if (skipReason) return { kind: "rejected", reason: skipReason } as ReserveResult;
    return { kind: "reserved", attemptId: attempt.id } as ReserveResult;
  });
}

/**
 * Performs the budget check for a "requested" attempt inside a claim-locked
 * transaction and flips it to "reserved" (or "skipped" when over budget).
 */
async function claimRequestedAttempt(attemptId: string, now: Date): Promise<"reserved" | "skipped" | "gone"> {
  const maxPerClaim = num(process.env.CLAIM_AUTO_CALL_MAX_PER_CLAIM_PER_DAY, 5);
  const maxPerAction = num(process.env.CLAIM_AUTO_CALL_MAX_PER_ACTION, 3);
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string; claimId: string; actionId: string | null; status: string }>>`
      SELECT id, "claimId", "actionId", status FROM "ClaimAutoCallAttempt"
      WHERE id = ${attemptId} FOR UPDATE
    `;
    const attempt = rows[0];
    if (!attempt || attempt.status !== "requested") return "gone" as const;
    await tx.$queryRaw`SELECT id FROM "Claim" WHERE id = ${attempt.claimId} FOR UPDATE`;

    const [claimCalls, actionCalls] = await Promise.all([
      tx.claimAutoCallAttempt.count({
        where: { claimId: attempt.claimId, status: { in: [...BUDGET_STATUSES] }, requestedAt: { gte: startOfDay(now) } },
      }),
      attempt.actionId
        ? tx.claimAutoCallAttempt.count({
            where: { claimId: attempt.claimId, actionId: attempt.actionId, status: { in: [...BUDGET_STATUSES] } },
          })
        : Promise.resolve(0),
    ]);

    const skipReason =
      claimCalls >= maxPerClaim ? "daily call limit reached for this claim"
      : attempt.actionId && actionCalls >= maxPerAction ? "call limit reached for this action"
      : null;

    await tx.claimAutoCallAttempt.update({
      where: { id: attemptId },
      data: { status: skipReason ? "skipped" : "reserved", lastError: skipReason },
    });
    return (skipReason ? "skipped" : "reserved") as "skipped" | "reserved";
  });
}

/** Errors where Twilio may have accepted the request despite the failure. */
function isAmbiguousDialError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /timeout|timed out|fetch failed|network|econnreset|econnrefused|socket hang up|aborted|ECONN/i.test(msg);
}

/**
 * Dials Twilio for a reserved attempt. Runs AFTER the reservation commits so a
 * slow provider never holds the claim row lock.
 */
async function initiateAttempt(attemptId: string, opts: { ivr?: string; language?: string; now?: Date }): Promise<PlaceCallResult> {
  const attempt = await prisma.claimAutoCallAttempt.findUnique({ where: { id: attemptId } });
  if (!attempt) return { ok: false, reason: "attempt not found" };
  if (attempt.status !== "reserved" && attempt.status !== "requested") {
    // Duplicate/already-processed — return its outcome without redialling.
    return attempt.providerSid
      ? { ok: true, sid: attempt.providerSid, attemptId, reason: `already ${attempt.status}` }
      : { ok: false, reason: `attempt already ${attempt.status}`, attemptId };
  }

  const partyId = attempt.partyId ?? (await resolvePartyId(attempt.claimId, null, attempt.actionId));
  if (!partyId) {
    await prisma.claimAutoCallAttempt.update({
      where: { id: attemptId },
      data: { status: "skipped", lastError: "no callable party on this claim", completedAt: new Date() },
    });
    return { ok: false, reason: "no callable party on this claim", attemptId };
  }

  const resolved = await resolveCallTarget(attempt.claimId, attempt.ownerId, partyId);
  if (resolved.error || !resolved.target) {
    await prisma.claimAutoCallAttempt.update({
      where: { id: attemptId },
      data: { status: "skipped", partyId, lastError: resolved.error ?? "party not callable", completedAt: new Date() },
    });
    return { ok: false, reason: resolved.error ?? "party not callable", attemptId };
  }

  const owner = await prisma.account.findUnique({
    where: { id: attempt.ownerId },
    select: { timezone: true, quietHoursStart: true, quietHoursEnd: true },
  });
  if (owner && isQuietHours(owner, opts.now ?? new Date())) {
    // Return to "requested" so a later tick retries after quiet hours end —
    // the durable row survives instead of the call being silently dropped.
    await prisma.claimAutoCallAttempt.updateMany({
      where: { id: attemptId, status: { in: ["reserved", "requested"] } },
      data: { status: "requested" },
    });
    return { ok: false, reason: "owner quiet hours", attemptId };
  }

  // Conditional transition reserved → initiating so two workers can't dial twice.
  const claimed = await prisma.claimAutoCallAttempt.updateMany({
    where: { id: attemptId, status: { in: ["reserved", "requested"] } },
    data: { status: "initiating", startedAt: new Date(), partyId: resolved.target.partyId },
  });
  if (claimed.count !== 1) return { ok: false, reason: "attempt already being processed", attemptId };

  const party = await prisma.claimParty.findFirst({
    where: { id: resolved.target.partyId, claimId: attempt.claimId },
    select: { name: true, role: true },
  });
  const partyLabel = party ? `${party.role}: ${party.name}` : null;

  let sid: string;
  try {
    sid = await dialContact(attempt.ownerId, resolved.target.contactId, resolved.target.phone, attempt.claimId, {
      ivr: opts.ivr,
      language: opts.language,
      partyId: resolved.target.partyId,
    });
  } catch (err) {
    const ambiguous = isAmbiguousDialError(err);
    await prisma.claimAutoCallAttempt.update({
      where: { id: attemptId },
      data: {
        status: ambiguous ? "unknown" : "failed",
        lastError: (err instanceof Error ? err.message : "dial failed").slice(0, 2000),
        completedAt: new Date(),
      },
    });
    return { ok: false, reason: err instanceof Error ? err.message : "dial failed", attemptId };
  }

  await prisma.claimAutoCallAttempt.update({
    where: { id: attemptId },
    data: { status: "queued", providerSid: sid },
  });

  await recordCallStatus(attempt.claimId, sid, "queued").catch((err) =>
    logger.error({ err, sid, attemptId }, "auto call placed but status not recorded"),
  );
  await recordClaimEvent({
    claimId: attempt.claimId,
    type: "system",
    summary: `Follow-up call placed${partyLabel ? ` to ${partyLabel}` : ""}`,
    data: {
      kind: "auto_call",
      source: attempt.source,
      actionId: attempt.actionId,
      partyId: resolved.target.partyId,
      sid,
      attemptId,
      at: (opts.now ?? new Date()).toISOString(),
    },
  });
  return { ok: true, sid, attemptId };
}

/**
 * Places an automatic follow-up call if every guard passes. The budget
 * reservation commits first; the Twilio dial happens afterwards.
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
  /** Stable dedupe key — callers should derive it from the approval/action. */
  idempotencyKey?: string;
}): Promise<PlaceCallResult> {
  const now = input.now ?? new Date();
  if (!autoCallsEnabled()) return { ok: false, reason: "auto calls disabled" };

  // Cheap pre-checks before consuming budget: no point reserving when the
  // owner is in quiet hours or there is nobody to call. initiateAttempt
  // re-validates everything after the reservation commits.
  const owner = await prisma.account.findUnique({
    where: { id: input.ownerId },
    select: { timezone: true, quietHoursStart: true, quietHoursEnd: true },
  });
  if (owner && isQuietHours(owner, now)) return { ok: false, reason: "owner quiet hours" };

  const partyId = input.partyId ?? (await resolvePartyId(input.claimId, null, input.actionId ?? null));
  if (!partyId) return { ok: false, reason: "no callable party on this claim" };

  const idempotencyKey =
    input.idempotencyKey ??
    `autocall:${input.source}:${input.claimId}:${input.actionId ?? "adhoc"}:${partyId ?? "auto"}:${now.toISOString()}`;

  let reservation: ReserveResult;
  try {
    reservation = await reserveAutoCallAttempt({
      claimId: input.claimId,
      ownerId: input.ownerId,
      actionId: input.actionId ?? null,
      partyId,
      source: input.source,
      idempotencyKey,
      now,
    });
  } catch (err) {
    // A DB failure BEFORE any dial must surface — never place a call we
    // failed to record.
    logger.error({ err, claimId: input.claimId, idempotencyKey }, "auto call reservation failed");
    return { ok: false, reason: "could not reserve call attempt" };
  }

  if (reservation.kind === "rejected") return { ok: false, reason: reservation.reason };
  if (reservation.kind === "duplicate") {
    const dup = reservation.attempt;
    if (dup.providerSid) return { ok: true, sid: dup.providerSid, attemptId: dup.id, reason: "duplicate request" };
    return { ok: false, reason: `duplicate request (attempt ${dup.status})`, attemptId: dup.id };
  }
  return initiateAttempt(reservation.attemptId, { ivr: input.ivr, language: input.language, now });
}

const STALE_INITIATING_MS = 10 * 60_000;
const STALE_REQUESTED_MS = 48 * 3600_000;

/**
 * Worker tick: promotes queued "requested" attempts through the budget check
 * and initiates eligible ones. Safe to run on every instance — row locks and
 * conditional updates prevent double dialing.
 */
export async function runAutoCallTick(now = new Date()): Promise<number> {
  if (!autoCallsEnabled()) return 0;

  // Stale recovery: an "initiating" attempt with no provider SID means the
  // process died mid-dial — the provider outcome is unknowable, so mark it
  // unknown for reconciliation instead of risking a duplicate call.
  await prisma.claimAutoCallAttempt.updateMany({
    where: {
      status: "initiating",
      providerSid: null,
      startedAt: { lt: new Date(now.getTime() - STALE_INITIATING_MS) },
    },
    data: { status: "unknown", lastError: "stale initiating attempt — provider outcome unknown", completedAt: now },
  });
  // Requested attempts that never got processed expire rather than dial days late.
  await prisma.claimAutoCallAttempt.updateMany({
    where: {
      status: "requested",
      requestedAt: { lt: new Date(now.getTime() - STALE_REQUESTED_MS) },
    },
    data: { status: "skipped", lastError: "request expired before processing", completedAt: now },
  });

  const pending = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "ClaimAutoCallAttempt"
    WHERE status = 'requested'
    ORDER BY "requestedAt" ASC
    LIMIT 25
    FOR UPDATE SKIP LOCKED
  `;

  let processed = 0;
  for (const { id } of pending) {
    try {
      const state = await claimRequestedAttempt(id, now);
      if (state !== "reserved") continue;
      const result = await initiateAttempt(id, { now });
      if (result.ok || result.reason !== "owner quiet hours") processed++;
      // Quiet-hours skips stay "reserved" and are retried on a later tick.
    } catch (err) {
      logger.error({ err, attemptId: id }, "auto call attempt processing failed");
    }
  }
  return processed;
}

/** Creates a durable "requested" attempt inside the caller's transaction. */
export async function enqueueAutoCallAttempt(
  tx: Prisma.TransactionClient,
  input: {
    claimId: string;
    ownerId: string;
    actionId?: string | null;
    partyId?: string | null;
    source: AutoCallSource;
    idempotencyKey: string;
    now?: Date;
  },
) {
  return tx.claimAutoCallAttempt.upsert({
    where: { idempotencyKey: input.idempotencyKey },
    create: {
      claimId: input.claimId,
      ownerId: input.ownerId,
      actionId: input.actionId ?? null,
      partyId: input.partyId ?? null,
      source: input.source,
      idempotencyKey: input.idempotencyKey,
      status: "requested",
      requestedAt: input.now ?? new Date(),
    },
    update: {},
  });
}
