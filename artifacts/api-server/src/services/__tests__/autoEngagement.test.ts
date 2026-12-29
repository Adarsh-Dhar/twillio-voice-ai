import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@workspace/db-prisma";
import { placeFollowUpCall, countAutoCalls, autoCallsEnabled } from "../actions/autoCallService";
import { executeCoordinationPlan } from "../coordination/coordinationExecutor";
import { runCoordinationTick } from "../coordination/coordinationWorker";
import { validateAppealDeadline, quoteFoundInSource } from "../disputes/appealDeadline";
import { buildClaimContext } from "../copilot/claimContext";
import { executeClaimTool } from "../copilot/claimToolExecutor";
import { createCopilotPendingAction, approveCopilotPendingAction } from "../copilot/copilotPendingActions";

vi.mock("../twilioCall", async (importActual) => {
  const actual = await importActual<typeof import("../twilioCall")>();
  return { ...actual, dialContact: vi.fn(async () => `CA_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`) };
});

const runId = `t-autoeng-${Date.now()}`;
const created = { accounts: [] as string[], claims: [] as string[] };
let seq = 0;
const ENV_KEYS = [
  "CLAIM_AUTO_CALLS_ENABLED", "CLAIM_AUTO_CALLS_IN_TESTS",
  "CLAIM_AUTO_CALL_MAX_PER_CLAIM_PER_DAY", "CLAIM_AUTO_CALL_MAX_PER_ACTION",
  "CLAIM_AUTO_COORDINATION_ENABLED", "CLAIM_AUTO_COORDINATION_IN_TESTS", "CLAIM_AUTO_SHARE_MIN_AGE_MINUTES",
];
const savedEnv: Record<string, string | undefined> = {};

async function fixture(opts: { quietHours?: boolean; party?: boolean } = {}) {
  const id = `${runId}-${++seq}`;
  const owner = await prisma.account.create({
    data: {
      email: `${id}-o@example.com`, name: "Owner",
      ...(opts.quietHours ? { quietHoursStart: 0, quietHoursEnd: 24 } : {}),
    },
  });
  const contact = await prisma.account.create({
    data: { email: `${id}-c@example.com`, name: "Insurer Contact", isService: true, ownerId: owner.id, phone: "+14155550123" },
  });
  const claim = await prisma.claim.create({ data: { ownerId: owner.id, contactId: contact.id, claimNumber: `CLM-${id}` } });
  created.accounts.push(owner.id, contact.id);
  created.claims.push(claim.id);
  let partyId: string | null = null;
  if (opts.party !== false) {
    const party = await prisma.claimParty.create({
      data: { claimId: claim.id, role: "insurer", name: "Acme Insurance", contactId: contact.id, communicationAllowed: true },
    });
    partyId = party.id;
  }
  return { owner, contact, claim, partyId };
}

beforeEach(() => {
  for (const k of ENV_KEYS) {
    if (!(k in savedEnv)) savedEnv[k] = process.env[k];
  }
  process.env.CLAIM_AUTO_CALLS_IN_TESTS = "true";
  process.env.CLAIM_AUTO_CALLS_ENABLED = "true";
  delete process.env.CLAIM_AUTO_CALL_MAX_PER_CLAIM_PER_DAY;
  delete process.env.CLAIM_AUTO_CALL_MAX_PER_ACTION;
  process.env.CLAIM_AUTO_COORDINATION_ENABLED = "true";
  process.env.CLAIM_AUTO_COORDINATION_IN_TESTS = "true";
  process.env.CLAIM_AUTO_SHARE_MIN_AGE_MINUTES = "0";
});

afterAll(async () => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  await prisma.externalShare.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.documentRequestDelivery.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.documentRequest.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimAutoCallAttempt.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimCopilotPendingAction.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimAction.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.notificationOutbox.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimParty.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimEvent.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claim.deleteMany({ where: { id: { in: created.claims } } });
  await prisma.account.deleteMany({ where: { id: { in: created.accounts } } });
});

describe("auto follow-up calls", () => {
  it("is disabled unless CLAIM_AUTO_CALLS_ENABLED=true, and in tests unless opted in", () => {
    // Default: disabled even outside tests.
    delete process.env.CLAIM_AUTO_CALLS_ENABLED;
    expect(autoCallsEnabled()).toBe(false);
    process.env.CLAIM_AUTO_CALLS_ENABLED = "true";
    expect(autoCallsEnabled()).toBe(true);
    process.env.CLAIM_AUTO_CALLS_ENABLED = "false";
    expect(autoCallsEnabled()).toBe(false);
    process.env.CLAIM_AUTO_CALLS_ENABLED = "true";
    process.env.CLAIM_AUTO_CALLS_IN_TESTS = "false";
    expect(autoCallsEnabled()).toBe(false);
    process.env.CLAIM_AUTO_CALLS_IN_TESTS = "true";
    expect(autoCallsEnabled()).toBe(true);
  });

  it("places a consent-first call and records it on the claim timeline", async () => {
    const { owner, claim, partyId } = await fixture();
    const res = await placeFollowUpCall({ claimId: claim.id, ownerId: owner.id, partyId, source: "copilot" });
    expect(res.ok).toBe(true);
    expect(res.sid).toMatch(/^CA_test_/);

    const events = await prisma.claimEvent.findMany({
      where: { claimId: claim.id, type: "system", summary: { contains: "Follow-up call placed" } },
    });
    expect(events).toHaveLength(1);
    expect((events[0].data as { kind?: string; source?: string }).kind).toBe("auto_call");
    expect((events[0].data as { source?: string }).source).toBe("copilot");

    // The Twilio status callback row also exists for the timeline.
    const callEvent = await prisma.claimEvent.findFirst({ where: { claimId: claim.id, providerSid: res.sid } });
    expect(callEvent).not.toBeNull();
    expect(await countAutoCalls(claim.id)).toBe(1);
  });

  it("enforces the per-claim daily budget", async () => {
    const { owner, claim, partyId } = await fixture();
    process.env.CLAIM_AUTO_CALL_MAX_PER_CLAIM_PER_DAY = "1";
    const first = await placeFollowUpCall({ claimId: claim.id, ownerId: owner.id, partyId, source: "auto_reminder" });
    expect(first.ok).toBe(true);
    const second = await placeFollowUpCall({ claimId: claim.id, ownerId: owner.id, partyId, source: "auto_reminder" });
    expect(second.ok).toBe(false);
    expect(second.reason).toMatch(/daily call limit/);
  });

  it("refuses to call during owner quiet hours", async () => {
    const { owner, claim, partyId } = await fixture({ quietHours: true });
    const res = await placeFollowUpCall({ claimId: claim.id, ownerId: owner.id, partyId, source: "copilot" });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("owner quiet hours");
    expect(await countAutoCalls(claim.id)).toBe(0);
  });

  it("returns a reason when no callable party exists", async () => {
    const { owner, claim } = await fixture({ party: false });
    const res = await placeFollowUpCall({ claimId: claim.id, ownerId: owner.id, source: "copilot" });
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/no callable party/);
  });
});

describe("coordination executor", () => {
  it("auto-creates a secure upload link for a pending document request", async () => {
    const { claim, partyId } = await fixture();
    const request = await prisma.documentRequest.create({
      data: { claimId: claim.id, partyId, title: "Hospital discharge summary", status: "pending" },
    });
    const res = await executeCoordinationPlan(claim.id, { minRequestAgeMinutes: 0 });
    expect(res.shared.map((s) => s.requestId)).toContain(request.id);

    const updated = await prisma.documentRequest.findUnique({ where: { id: request.id } });
    expect(updated?.status).toBe("shared");
    const share = await prisma.externalShare.findFirst({
      where: { resourceType: "document_request", resourceId: request.id, revokedAt: null },
    });
    expect(share).not.toBeNull();

    // Idempotent: a second run must not create another share.
    const again = await executeCoordinationPlan(claim.id, { minRequestAgeMinutes: 0 });
    expect(again.shared).toHaveLength(0);
    expect(await prisma.externalShare.count({ where: { resourceType: "document_request", resourceId: request.id } })).toBe(1);
  });

  it("does nothing when auto coordination is disabled", async () => {
    const { claim, partyId } = await fixture();
    await prisma.documentRequest.create({
      data: { claimId: claim.id, partyId, title: "Bill", status: "pending" },
    });
    process.env.CLAIM_AUTO_COORDINATION_ENABLED = "false";
    const res = await executeCoordinationPlan(claim.id, { minRequestAgeMinutes: 0 });
    expect(res.shared).toHaveLength(0);
    expect(res.followUpsScheduled).toHaveLength(0);
  });

  it("is off by default unless CLAIM_AUTO_COORDINATION_ENABLED=true", async () => {
    const { claim, partyId } = await fixture();
    await prisma.documentRequest.create({
      data: { claimId: claim.id, partyId, title: "Bill", status: "pending" },
    });
    delete process.env.CLAIM_AUTO_COORDINATION_ENABLED;
    const res = await executeCoordinationPlan(claim.id, { minRequestAgeMinutes: 0 });
    expect(res.shared).toHaveLength(0);
  });

  it("the background worker requires persisted per-claim owner approval", async () => {
    const { owner, claim, partyId } = await fixture();
    const request = await prisma.documentRequest.create({
      data: { claimId: claim.id, partyId, title: "Old bill", status: "pending", createdAt: new Date(Date.now() - 2 * 3600_000) },
    });

    // No persisted approval: the tick must not touch the claim.
    expect(await runCoordinationTick(new Date())).toBe(0);
    expect(await prisma.externalShare.count({ where: { resourceId: request.id } })).toBe(0);

    // executeCoordinationPlan with requirePersistedApproval also refuses.
    const refused = await executeCoordinationPlan(claim.id, { minRequestAgeMinutes: 0, requirePersistedApproval: true });
    expect(refused.shared).toHaveLength(0);

    // Owner persists approval — now the worker may run the plan.
    await prisma.claim.update({
      where: { id: claim.id },
      data: { autoCoordinationApprovedAt: new Date(), autoCoordinationApprovedBy: owner.id },
    });
    await runCoordinationTick(new Date());
    expect(await prisma.externalShare.count({ where: { resourceType: "document_request", resourceId: request.id, revokedAt: null } })).toBe(1);
  });
});

describe("copilot consequential tools", () => {
  async function approveViaPendingAction(owner: { id: string }, claim: { id: string }, tool: string, args: Record<string, unknown>) {
    const convo = await prisma.claimCopilotConversation.create({
      data: { ownerId: owner.id, claimId: claim.id, title: "test" },
    });
    const pending = await createCopilotPendingAction({
      ownerId: owner.id, claimId: claim.id, conversationId: convo.id, toolName: tool, arguments: args,
    });
    expect(pending.status).toBe("pending");
    return approveCopilotPendingAction({
      ownerId: owner.id, claimId: claim.id, conversationId: convo.id, actionId: pending.id,
    });
  }

  it("send_document_request creates the request and a secure link", async () => {
    const { owner, claim, partyId } = await fixture();
    const { result } = await approveViaPendingAction(owner, claim, "send_document_request", {
      title: "Itemized hospital bill", partyId, documentType: "bill",
    });
    expect(result?.ok).toBe(true);
    const data = result?.data as { requestId: string; status: string; shareUrl: string };
    expect(data.status).toBe("shared");
    expect(data.shareUrl).toMatch(/^\/share\//);
    const request = await prisma.documentRequest.findUnique({ where: { id: data.requestId } });
    expect(request?.claimId).toBe(claim.id);
    expect(request?.partyId).toBe(partyId);
  });

  it("schedule_claim_follow_up creates an active insurer_follow_up action", async () => {
    const { owner, claim, partyId } = await fixture();
    const { result } = await approveViaPendingAction(owner, claim, "schedule_claim_follow_up", { partyId });
    expect(result?.ok).toBe(true);
    const data = result?.data as { actionId: string; status: string; created: boolean };
    expect(data.created).toBe(true);
    const action = await prisma.claimAction.findUnique({ where: { id: data.actionId } });
    expect(action?.category).toBe("insurer_follow_up");
    expect(action?.status).toBe("active");
    expect(action?.requiresApproval).toBe(false);
    expect(action?.nextReminderAt).not.toBeNull();
  });

  it("initiate_claim_call places a call through the guarded path", async () => {
    const { owner, claim, partyId } = await fixture();
    const { result } = await approveViaPendingAction(owner, claim, "initiate_claim_call", { partyId });
    expect(result?.ok).toBe(true);
    const data = result?.data as { callPlaced: boolean; callSid?: string; reason?: string };
    expect(data.callPlaced).toBe(true);
    expect(data.callSid).toMatch(/^CA_test_/);
    const event = await prisma.claimEvent.findFirst({
      where: { claimId: claim.id, type: "system" },
      orderBy: { createdAt: "desc" },
    });
    expect((event?.data as { source?: string })?.source).toBe("copilot");
  });

  it("initiate_claim_call fails truthfully when the party does not allow contact", async () => {
    const { owner, claim, partyId } = await fixture();
    await prisma.claimParty.update({ where: { id: partyId! }, data: { communicationAllowed: false } });
    const { result } = await approveViaPendingAction(owner, claim, "initiate_claim_call", { partyId });
    expect(result?.ok).toBe(false);
    expect(result?.error).toMatch(/Call not placed/);
  });

  it("coordinate_claim executes the plan for the claim", async () => {
    const { owner, claim, partyId } = await fixture();
    await prisma.documentRequest.create({
      data: { claimId: claim.id, partyId, title: "Discharge summary", status: "pending" },
    });
    const { result } = await approveViaPendingAction(owner, claim, "coordinate_claim", {});
    expect(result?.ok).toBe(true);
    const data = result?.data as { shared: unknown[]; followUpsScheduled: unknown[] };
    expect(data.shared.length).toBeGreaterThan(0);
  });

  it("coordinate_claim runs via an approved action even when background coordination is disabled", async () => {
    const { owner, claim, partyId } = await fixture();
    const request = await prisma.documentRequest.create({
      data: { claimId: claim.id, partyId, title: "Itemized bill", status: "pending" },
    });
    process.env.CLAIM_AUTO_COORDINATION_ENABLED = "false";
    const { result } = await approveViaPendingAction(owner, claim, "coordinate_claim", {});
    expect(result?.ok).toBe(true);
    const data = result?.data as { shared: { requestId: string }[] };
    expect(data.shared.map((s) => s.requestId)).toContain(request.id);
    const share = await prisma.externalShare.findFirst({
      where: { resourceType: "document_request", resourceId: request.id, revokedAt: null },
    });
    expect(share).not.toBeNull();
  });

  it("background coordination stays disabled when the flag is false, even with persisted claim approval", async () => {
    const { owner, claim, partyId } = await fixture();
    const request = await prisma.documentRequest.create({
      data: { claimId: claim.id, partyId, title: "Old bill", status: "pending", createdAt: new Date(Date.now() - 2 * 3600_000) },
    });
    process.env.CLAIM_AUTO_COORDINATION_ENABLED = "false";
    await prisma.claim.update({
      where: { id: claim.id },
      data: { autoCoordinationApprovedAt: new Date(), autoCoordinationApprovedBy: owner.id },
    });
    expect(await runCoordinationTick(new Date())).toBe(0);
    expect(await prisma.externalShare.count({ where: { resourceId: request.id } })).toBe(0);
    const res = await executeCoordinationPlan(claim.id, { minRequestAgeMinutes: 0, requirePersistedApproval: true });
    expect(res.shared).toHaveLength(0);
  });

  it("coordinate_claim rejects direct execution without an approved pending action", async () => {
    const { owner, claim } = await fixture();
    const ctx = await buildClaimContext(owner.id, claim.id);
    expect(ctx).not.toBeNull();
    const res = await executeClaimTool("coordinate_claim", {}, ctx!, owner.id);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/approved pending action/);
  });

  it("an unapproved or mismatched pending action cannot bypass the disabled flag", async () => {
    const { owner, claim, partyId } = await fixture();
    await prisma.documentRequest.create({
      data: { claimId: claim.id, partyId, title: "Bill", status: "pending" },
    });
    process.env.CLAIM_AUTO_COORDINATION_ENABLED = "false";
    const convo = await prisma.claimCopilotConversation.create({
      data: { ownerId: owner.id, claimId: claim.id, title: "test" },
    });
    const pending = await createCopilotPendingAction({
      ownerId: owner.id, claimId: claim.id, conversationId: convo.id, toolName: "coordinate_claim", arguments: {},
    });

    // Still "pending" — never approved.
    const unapproved = await executeCoordinationPlan(claim.id, {
      minRequestAgeMinutes: 0,
      approvedAction: { pendingActionId: pending.id, ownerId: owner.id },
    });
    expect(unapproved.shared).toHaveLength(0);
    expect(unapproved.blocked).toBeTruthy();

    // Right action id, wrong owner.
    const other = await prisma.account.create({ data: { email: `${runId}-other@example.com`, name: "Other" } });
    created.accounts.push(other.id);
    const wrongOwner = await executeCoordinationPlan(claim.id, {
      minRequestAgeMinutes: 0,
      approvedAction: { pendingActionId: pending.id, ownerId: other.id },
    });
    expect(wrongOwner.shared).toHaveLength(0);
    expect(wrongOwner.blocked).toBeTruthy();
    expect(await prisma.externalShare.count({ where: { claimId: claim.id } })).toBe(0);
  });

  it("repeated approval cannot duplicate coordination actions", async () => {
    const { owner, claim, partyId } = await fixture();
    const request = await prisma.documentRequest.create({
      data: { claimId: claim.id, partyId, title: "Discharge summary", status: "pending" },
    });
    process.env.CLAIM_AUTO_COORDINATION_ENABLED = "false";

    const convo = await prisma.claimCopilotConversation.create({
      data: { ownerId: owner.id, claimId: claim.id, title: "test" },
    });
    const pending = await createCopilotPendingAction({
      ownerId: owner.id, claimId: claim.id, conversationId: convo.id, toolName: "coordinate_claim", arguments: {},
    });
    const first = await approveCopilotPendingAction({
      ownerId: owner.id, claimId: claim.id, conversationId: convo.id, actionId: pending.id,
    });
    expect(first.result?.ok).toBe(true);
    expect(await prisma.externalShare.count({
      where: { resourceType: "document_request", resourceId: request.id, revokedAt: null },
    })).toBe(1);

    // Re-approving the same action returns the stored result — no re-run.
    const again = await approveCopilotPendingAction({
      ownerId: owner.id, claimId: claim.id, conversationId: convo.id, actionId: pending.id,
    });
    expect(again.result?.ok).toBe(true);
    expect(await prisma.externalShare.count({
      where: { resourceType: "document_request", resourceId: request.id },
    })).toBe(1);

    // A fresh approval for the same intent runs again but stays idempotent:
    // the live share already exists, so no duplicate link is created.
    const convo2 = await prisma.claimCopilotConversation.create({
      data: { ownerId: owner.id, claimId: claim.id, title: "test2" },
    });
    const pending2 = await createCopilotPendingAction({
      ownerId: owner.id, claimId: claim.id, conversationId: convo2.id, toolName: "coordinate_claim", arguments: {},
    });
    const second = await approveCopilotPendingAction({
      ownerId: owner.id, claimId: claim.id, conversationId: convo2.id, actionId: pending2.id,
    });
    expect(second.result?.ok).toBe(true);
    expect(await prisma.externalShare.count({
      where: { resourceType: "document_request", resourceId: request.id },
    })).toBe(1);
  });
});

describe("appeal deadline validation", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  const source = "You must submit your appeal by 15 March 2026. Failure to do so will close the claim.";

  it("accepts a quote-verified deadline, including a past one", () => {
    const v = validateAppealDeadline({
      raw: "2025-03-15", quote: "submit your appeal by 15 March 2025", sourceText: "You must submit your appeal by 15 March 2025. Failure to do so will close the claim.", now,
    });
    // The quote is found verbatim in the source and states the date, so even
    // a past date is accepted.
    expect(v.accepted).toBe(true);
    expect(v.verified).toBe(true);
  });

  it("rejects a real quote that does not state the extracted date", () => {
    // The sentence exists in the source, but it states a different date —
    // pairing it with an invented deadline must not verify.
    const v = validateAppealDeadline({
      raw: "2026-03-15", quote: "submit your appeal by 15 March 2026", sourceText: source, now,
    });
    // Here the quote DOES state 2026-03-15, so this verifies — the mismatch
    // case is covered by the next assertion with a different raw date.
    expect(v.accepted).toBe(true);
    const mismatch = validateAppealDeadline({
      raw: "2026-04-01", quote: "submit your appeal by 15 March 2026", sourceText: source, now,
    });
    expect(mismatch.accepted).toBe(false);
    expect(mismatch.verified).toBe(false);
    expect(mismatch.deadlineAt).toBeNull();
    expect(mismatch.suggestedDeadlineAt?.toISOString().slice(0, 10)).toBe("2026-04-01");
    expect(mismatch.reason).toMatch(/does not state the extracted date/);
  });

  it("verifies the quote verbatim against source text", () => {
    expect(quoteFoundInSource("submit your appeal by 15 March 2026", source)).toBe(true);
    expect(quoteFoundInSource("appeal by 1 January 2030", source)).toBe(false);
  });

  it("rejects unparseable and absurd dates", () => {
    expect(validateAppealDeadline({ raw: "not a date", now }).accepted).toBe(false);
    expect(validateAppealDeadline({ raw: "2050-01-01", now }).accepted).toBe(false);
    expect(validateAppealDeadline({ raw: "1990-01-01", now }).accepted).toBe(false);
    expect(validateAppealDeadline({ raw: null, now }).accepted).toBe(false);
  });

  it("rejects a past deadline without a verifiable quote", () => {
    const v = validateAppealDeadline({ raw: "2025-06-01", quote: "some quote not in source", sourceText: source, now });
    expect(v.accepted).toBe(false);
    expect(v.reason).toMatch(/past deadline/);
  });

  it("returns an unverified future deadline as a suggestion, never deadlineAt", () => {
    const v = validateAppealDeadline({ raw: "2026-03-15", now });
    expect(v.accepted).toBe(false);
    expect(v.verified).toBe(false);
    expect(v.deadlineAt).toBeNull();
    expect(v.suggestedDeadlineAt?.toISOString().slice(0, 10)).toBe("2026-03-15");
  });
});
