import { prisma } from "@workspace/db-prisma";
import { getPartyResponsibilities } from "./partyDirectory";
import { planCoordination } from "./communicationPlanner";
import { shareDocumentRequest } from "./documentRequests";
import { proposeClaimAction } from "../actions/actionService";
import { recordClaimEvent } from "../events/claimEvents";

/**
 * Executes the coordination plan automatically, within configured limits.
 * "Send" for a document request means creating its secure upload link. When
 * CLAIM_DOCUMENT_DELIVERY_ENABLED=true and the party has authorized email or
 * SMS, the link is also delivered externally; otherwise it is recorded on the
 * claim timeline for the policyholder to pass along.
 */

/**
 * Kill switch: automatic coordination is OPT-IN — the env flag must be
 * exactly "true", and the background worker additionally requires a persisted
 * per-claim owner approval (see Claim.autoCoordinationApprovedAt). An approved
 * copilot `coordinate_claim` action is the explicit per-run approval path.
 */
export function autoCoordinationEnabled(): boolean {
  if (process.env.CLAIM_AUTO_COORDINATION_ENABLED !== "true") return false;
  if ((process.env.VITEST === "true" || process.env.NODE_ENV === "test") && process.env.CLAIM_AUTO_COORDINATION_IN_TESTS !== "true") {
    return false;
  }
  return true;
}

const num = (env: string | undefined, fallback: number) => {
  const n = Number(env);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

function startOfDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

async function sharesCreatedToday(claimId: string, now: Date): Promise<number> {
  return prisma.externalShare.count({
    where: { claimId, createdAt: { gte: startOfDay(now) } },
  });
}

async function hasLiveShare(requestId: string, now: Date): Promise<boolean> {
  const share = await prisma.externalShare.findFirst({
    where: {
      resourceType: "document_request",
      resourceId: requestId,
      revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    select: { id: true },
  });
  return !!share;
}

export interface CoordinationRunResult {
  shared: { requestId: string; title: string; partyId: string | null; url: string }[];
  followUpsScheduled: { actionId: string; title: string; partyId: string }[];
  skipped: { partyId: string; reason: string }[];
  /** Set when an explicitly approved run was refused — callers must not report success. */
  blocked?: string;
}

/**
 * Runs planCoordination for a claim and performs the safe subset automatically:
 * pending document requests older than `minRequestAgeMinutes` get a secure
 * upload link (bounded per claim per day), and overdue insurer/TPA parties get
 * an active follow-up action that the reminder worker can auto-dial.
 */
export async function executeCoordinationPlan(claimId: string, opts: {
  minRequestAgeMinutes?: number;
  now?: Date;
  /** When true, the claim must carry a persisted owner approval to run unattended. */
  requirePersistedApproval?: boolean;
  /**
   * Explicit one-time approval: the id of a copilot pending action the owner
   * approved for `coordinate_claim`. When valid, this bypasses ONLY the
   * background auto-coordination flag — it is still bound by every other
   * limit (share caps, live-share idempotency, follow-up dedupe, archived
   * claims). It never substitutes for `requirePersistedApproval` on the
   * background worker path.
   */
  approvedAction?: { pendingActionId: string; ownerId: string };
} = {}): Promise<CoordinationRunResult> {
  const now = opts.now ?? new Date();
  const empty: CoordinationRunResult = { shared: [], followUpsScheduled: [], skipped: [] };
  const blocked = (reason: string): CoordinationRunResult => ({ ...empty, blocked: reason });

  // Validate the explicit approval before anything else runs. The pending
  // action must belong to this owner and claim, be a coordinate_claim action,
  // be in an approved/executing state, and not already executed.
  let explicitApproval = false;
  if (opts.approvedAction) {
    const pending = await prisma.claimCopilotPendingAction.findFirst({
      where: {
        id: opts.approvedAction.pendingActionId,
        ownerId: opts.approvedAction.ownerId,
        claimId,
        toolName: "coordinate_claim",
        status: { in: ["approved", "executing"] },
      },
      select: { id: true },
    });
    explicitApproval = !!pending;
    if (!explicitApproval) {
      return blocked("Coordination was not executed: the approved action is missing, not approved, already executed, or does not belong to this claim.");
    }
  }

  if (!autoCoordinationEnabled() && !explicitApproval) return empty;

  const claim = await prisma.claim.findUnique({
    where: { id: claimId },
    select: { id: true, ownerId: true, archivedAt: true, autoCoordinationApprovedAt: true },
  });
  if (!claim || claim.archivedAt) {
    return opts.approvedAction ? blocked("Coordination was not executed: the claim was not found or is archived.") : empty;
  }
  if (opts.requirePersistedApproval && !claim.autoCoordinationApprovedAt) return empty;

  const minAgeMs = num(process.env.CLAIM_AUTO_SHARE_MIN_AGE_MINUTES, 60) * 60_000;
  const minRequestAgeMinutes = opts.minRequestAgeMinutes ?? Math.round(minAgeMs / 60_000);
  const maxSharesPerDay = num(process.env.CLAIM_AUTO_SHARE_MAX_PER_CLAIM_PER_DAY, 10);
  const maxFollowUps = num(process.env.CLAIM_AUTO_FOLLOW_UPS_MAX_PER_RUN, 5);

  const responsibilities = await getPartyResponsibilities(claimId);
  const suggestions = planCoordination(responsibilities);
  const result: CoordinationRunResult = { shared: [], followUpsScheduled: [], skipped: [] };

  let sharesToday = await sharesCreatedToday(claimId, now);

  for (const suggestion of suggestions) {
    const resp = responsibilities.find((r) => r.partyId === suggestion.partyId);
    if (!resp) continue;

    // 1. Secure upload links for pending document requests.
    const pending = resp.outstanding.documentRequests.filter((r) => r.status === "pending");
    for (const req of pending) {
      const full = await prisma.documentRequest.findFirst({
        where: { id: req.id, claimId },
        select: { id: true, title: true, createdAt: true, partyId: true },
      });
      if (!full) continue;
      const ageMinutes = (now.getTime() - full.createdAt.getTime()) / 60_000;
      if (ageMinutes < minRequestAgeMinutes) {
        result.skipped.push({ partyId: suggestion.partyId, reason: `request "${req.title}" too recent to auto-share` });
        continue;
      }
      if (sharesToday >= maxSharesPerDay) {
        result.skipped.push({ partyId: suggestion.partyId, reason: "daily share-link limit reached" });
        break;
      }
      if (await hasLiveShare(full.id, now)) continue;
      const shared = await shareDocumentRequest({ claimId, requestId: full.id }).catch(() => null);
      if (!shared) {
        result.skipped.push({ partyId: suggestion.partyId, reason: `could not share "${req.title}"` });
        continue;
      }
      sharesToday++;
      result.shared.push({ requestId: full.id, title: full.title, partyId: full.partyId, url: shared.url });
      // Best-effort external delivery on party-authorized channels. Delivery
      // failures never roll back the share — the link stays valid for manual
      // sharing and every attempt is recorded as a DocumentRequestDelivery.
      if (full.partyId) {
        const { deliverOnPermittedChannels } = await import("./documentRequestDelivery");
        await deliverOnPermittedChannels({
          requestId: full.id,
          claimId,
          partyId: full.partyId,
          shareUrl: shared.url,
          shareId: shared.share.id,
          ownerId: claim.ownerId,
        }).catch(() => []);
      }
      await recordClaimEvent({
        claimId,
        type: "system",
        summary: `Secure upload link auto-created for: ${full.title}`,
        data: { source: "auto_coordination", documentRequestId: full.id, partyId: full.partyId, shareId: shared.share.id },
      }).catch(() => {});
    }

    // 2. Overdue insurer/TPA parties get an active follow-up action (auto-dial
    //    eligible through the reminder worker, still bound by call budgets).
    const overdue = [...resp.outstanding.actions, ...resp.outstanding.evidence, ...resp.outstanding.documentRequests]
      .some((x) => x.dueAt && x.dueAt < now);
    if ((resp.role === "insurer" || resp.role === "tpa") && overdue && result.followUpsScheduled.length < maxFollowUps) {
      const { action, created } = await proposeClaimAction({
        claimId,
        title: `Follow up with ${resp.name} on outstanding claim items`,
        description: `Auto-scheduled by the coordination engine: ${suggestion.suggestion}`,
        category: "insurer_follow_up",
        responsiblePartyId: resp.partyId,
        dueAt: now,
        requiresApproval: false,
        sourceType: "system",
        actorId: claim.ownerId,
      });
      if (created) {
        result.followUpsScheduled.push({ actionId: action.id, title: action.title, partyId: resp.partyId });
      }
    }
  }

  return result;
}
