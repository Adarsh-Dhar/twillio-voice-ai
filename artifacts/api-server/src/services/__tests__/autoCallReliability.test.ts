import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@workspace/db-prisma";
import {
  autoCallsEnabled,
  countAutoCalls,
  enqueueAutoCallAttempt,
  placeFollowUpCall,
  runAutoCallTick,
} from "../actions/autoCallService";
import { runReminderTick } from "../actions/claimReminderWorker";

const mocks = vi.hoisted(() => ({ dialContact: vi.fn() }));

// Twilio is faked — dialContact is the only network edge.
vi.mock("../twilioCall", async (importActual) => {
  const actual = await importActual<typeof import("../twilioCall")>();
  return { ...actual, dialContact: mocks.dialContact };
});

const runId = `t-autocall-${Date.now()}`;
const created = { accounts: [] as string[], claims: [] as string[] };
let seq = 0;
const ENV_KEYS = [
  "CLAIM_AUTO_CALLS_ENABLED",
  "CLAIM_AUTO_CALLS_IN_TESTS",
  "CLAIM_AUTO_CALL_MAX_PER_CLAIM_PER_DAY",
  "CLAIM_AUTO_CALL_MAX_PER_ACTION",
];
const savedEnv: Record<string, string | undefined> = {};

async function fixture() {
  const id = `${runId}-${++seq}`;
  const owner = await prisma.account.create({ data: { email: `${id}-o@example.com`, name: "Owner" } });
  const contact = await prisma.account.create({
    data: { email: `${id}-c@example.com`, name: "Insurer Contact", isService: true, ownerId: owner.id, phone: "+14155550123" },
  });
  const claim = await prisma.claim.create({ data: { ownerId: owner.id, contactId: contact.id, claimNumber: `CLM-${id}` } });
  const party = await prisma.claimParty.create({
    data: { claimId: claim.id, role: "insurer", name: "Acme Insurance", contactId: contact.id, communicationAllowed: true },
  });
  created.accounts.push(owner.id, contact.id);
  created.claims.push(claim.id);
  return { owner, contact, claim, party };
}

const attemptFor = (claimId: string) =>
  prisma.claimAutoCallAttempt.findFirst({ where: { claimId }, orderBy: { createdAt: "desc" } });

beforeEach(() => {
  for (const k of ENV_KEYS) {
    if (!(k in savedEnv)) savedEnv[k] = process.env[k];
  }
  process.env.CLAIM_AUTO_CALLS_ENABLED = "true";
  process.env.CLAIM_AUTO_CALLS_IN_TESTS = "true";
  delete process.env.CLAIM_AUTO_CALL_MAX_PER_CLAIM_PER_DAY;
  delete process.env.CLAIM_AUTO_CALL_MAX_PER_ACTION;
  mocks.dialContact.mockReset();
  mocks.dialContact.mockImplementation(async () => `CA_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
});

afterAll(async () => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await prisma.claimAutoCallAttempt.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.notificationOutbox.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimAction.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimParty.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimEvent.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claim.deleteMany({ where: { id: { in: created.claims } } });
  await prisma.account.deleteMany({ where: { id: { in: created.accounts } } });
});

describe("auto call kill switch", () => {
  it("stays disabled unless CLAIM_AUTO_CALLS_ENABLED=true", async () => {
    const { owner, claim, party } = await fixture();
    delete process.env.CLAIM_AUTO_CALLS_ENABLED;
    const res = await placeFollowUpCall({ claimId: claim.id, ownerId: owner.id, partyId: party.id, source: "copilot" });
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/disabled/);
    expect(mocks.dialContact).not.toHaveBeenCalled();
    expect(await prisma.claimAutoCallAttempt.count({ where: { claimId: claim.id } })).toBe(0);
  });

  it("autoCallsEnabled() requires the explicit flag even outside tests", () => {
    delete process.env.CLAIM_AUTO_CALLS_ENABLED;
    expect(autoCallsEnabled()).toBe(false);
    process.env.CLAIM_AUTO_CALLS_ENABLED = "true";
    process.env.CLAIM_AUTO_CALLS_IN_TESTS = "false";
    expect(autoCallsEnabled()).toBe(false);
  });
});

describe("atomic budget reservation", () => {
  it("two simultaneous attempts cannot exceed the daily budget", async () => {
    const { owner, claim, party } = await fixture();
    process.env.CLAIM_AUTO_CALL_MAX_PER_CLAIM_PER_DAY = "1";

    const [a, b] = await Promise.all([
      placeFollowUpCall({ claimId: claim.id, ownerId: owner.id, partyId: party.id, source: "copilot", idempotencyKey: `k-a-${claim.id}` }),
      placeFollowUpCall({ claimId: claim.id, ownerId: owner.id, partyId: party.id, source: "copilot", idempotencyKey: `k-b-${claim.id}` }),
    ]);

    const oks = [a, b].filter((r) => r.ok);
    const fails = [a, b].filter((r) => !r.ok);
    expect(oks).toHaveLength(1);
    expect(fails).toHaveLength(1);
    expect(fails[0].reason).toMatch(/daily call limit/);
    expect(await countAutoCalls(claim.id)).toBe(1);
    expect(mocks.dialContact).toHaveBeenCalledTimes(1);
  });

  it("a duplicate idempotency key cannot create or dial another call", async () => {
    const { owner, claim, party } = await fixture();
    const key = `dup-${claim.id}`;
    const first = await placeFollowUpCall({ claimId: claim.id, ownerId: owner.id, partyId: party.id, source: "copilot", idempotencyKey: key });
    expect(first.ok).toBe(true);

    const second = await placeFollowUpCall({ claimId: claim.id, ownerId: owner.id, partyId: party.id, source: "copilot", idempotencyKey: key });
    expect(second.attemptId).toBe(first.attemptId);
    expect(await prisma.claimAutoCallAttempt.count({ where: { claimId: claim.id } })).toBe(1);
    expect(mocks.dialContact).toHaveBeenCalledTimes(1);
  });
});

describe("provider outcome recording", () => {
  it("records a definitive Twilio rejection as failed", async () => {
    const { owner, claim, party } = await fixture();
    mocks.dialContact.mockRejectedValueOnce(new Error("Twilio 400: Invalid 'To' phone number"));

    const res = await placeFollowUpCall({ claimId: claim.id, ownerId: owner.id, partyId: party.id, source: "copilot" });
    expect(res.ok).toBe(false);

    const attempt = await attemptFor(claim.id);
    expect(attempt?.status).toBe("failed");
    expect(attempt?.lastError).toMatch(/Invalid 'To'/);
    expect(attempt?.providerSid).toBeNull();
  });

  it("marks an ambiguous timeout as unknown and never redials it", async () => {
    const { owner, claim, party } = await fixture();
    mocks.dialContact.mockRejectedValueOnce(new Error("request timeout"));
    const key = `amb-${claim.id}`;

    const res = await placeFollowUpCall({ claimId: claim.id, ownerId: owner.id, partyId: party.id, source: "copilot", idempotencyKey: key });
    expect(res.ok).toBe(false);

    const attempt = await attemptFor(claim.id);
    expect(attempt?.status).toBe("unknown");

    // Replaying the same request returns the recorded outcome — no second dial.
    const replay = await placeFollowUpCall({ claimId: claim.id, ownerId: owner.id, partyId: party.id, source: "copilot", idempotencyKey: key });
    expect(replay.ok).toBe(false);
    expect(replay.attemptId).toBe(attempt?.id);
    expect(mocks.dialContact).toHaveBeenCalledTimes(1);
  });

  it("a database failure before the dial prevents any call", async () => {
    const { owner, party } = await fixture();
    // A reservation against a nonexistent claim fails the transaction on the
    // Claim FK — the same code path as any pre-dial persistence failure. The
    // call must never be placed without a durable attempt row.
    const res = await placeFollowUpCall({
      claimId: "nonexistent-claim",
      ownerId: owner.id,
      partyId: party.id,
      source: "copilot",
    });
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/reserve/);
    expect(mocks.dialContact).not.toHaveBeenCalled();
  });

  it("a database failure after the dial leaves a durable attempt that reconciles to unknown", async () => {
    const { owner, claim, party } = await fixture();
    // Force the post-dial status write to fail for real: providerSid is
    // unique, so returning an SID already recorded on another attempt makes
    // the "queued" update throw AFTER Twilio accepted the call.
    await prisma.claimAutoCallAttempt.create({
      data: {
        claimId: claim.id,
        ownerId: owner.id,
        partyId: party.id,
        source: "copilot",
        idempotencyKey: `sid-clash-${claim.id}`,
        status: "queued",
        providerSid: "CA_clash_sid",
      },
    });
    mocks.dialContact.mockResolvedValueOnce("CA_clash_sid");

    await expect(
      placeFollowUpCall({ claimId: claim.id, ownerId: owner.id, partyId: party.id, source: "copilot" }),
    ).rejects.toThrow();

    // Twilio WAS dialled — the durable row proves it and is reconcilable.
    expect(mocks.dialContact).toHaveBeenCalledTimes(1);
    const attempts = await prisma.claimAutoCallAttempt.findMany({ where: { claimId: claim.id, providerSid: null } });
    const stale = attempts.find((a) => a.status === "initiating");
    expect(stale).toBeTruthy();
    expect(stale?.providerSid).toBeNull();

    // After the stale window, the tick marks it unknown — never redials.
    const later = new Date(Date.now() + 11 * 60_000);
    await runAutoCallTick(later);
    const recovered = await prisma.claimAutoCallAttempt.findUnique({ where: { id: stale!.id } });
    expect(recovered?.status).toBe("unknown");
    expect(mocks.dialContact).toHaveBeenCalledTimes(1);
  });
});

describe("durable reminder-driven calls", () => {
  it("a committed reminder survives a 'crash' and the call is placed by the tick", async () => {
    const { owner, claim, party } = await fixture();
    const nextReminderAt = new Date(Date.now() - 60_000);
    const action = await prisma.claimAction.create({
      data: {
        claimId: claim.id,
        category: "insurer_follow_up",
        title: "Follow up on claim",
        status: "active",
        requiresApproval: false,
        responsiblePartyId: party.id,
        dueAt: nextReminderAt,
        nextReminderAt,
        reminderEnabled: true,
        reminderCount: 0,
        dedupeKey: `test-reminder-${claim.id}`,
      },
    });

    // The worker commits the reminder advance + the durable call request in
    // one transaction, then processes attempts. Simulate the crash boundary by
    // enqueueing inside a transaction and processing on a later tick.
    await prisma.$transaction(async (tx) => {
      await enqueueAutoCallAttempt(tx, {
        claimId: claim.id,
        ownerId: owner.id,
        actionId: action.id,
        partyId: party.id,
        source: "auto_reminder",
        idempotencyKey: `auto-reminder:${action.id}:${nextReminderAt.toISOString()}`,
      });
    });

    const requested = await prisma.claimAutoCallAttempt.findFirst({
      where: { claimId: claim.id, status: "requested" },
    });
    expect(requested).not.toBeNull();

    // "Restart": a fresh tick processes the durable request.
    const processed = await runAutoCallTick(new Date());
    expect(processed).toBeGreaterThanOrEqual(1);

    const done = await prisma.claimAutoCallAttempt.findUnique({ where: { id: requested!.id } });
    expect(done?.status).toBe("queued");
    expect(done?.providerSid).toMatch(/^CA_test_/);
    expect(mocks.dialContact).toHaveBeenCalledTimes(1);

    // Replaying the reminder tick cannot double-dial: the idempotency key is
    // already consumed and the attempt is no longer "requested".
    await runAutoCallTick(new Date());
    expect(mocks.dialContact).toHaveBeenCalledTimes(1);
    expect(await prisma.claimAutoCallAttempt.count({ where: { claimId: claim.id } })).toBe(1);
  });

  it("runReminderTick enqueues the call attempt inside the reminder transaction", async () => {
    const { owner, claim, party } = await fixture();
    const nextReminderAt = new Date(Date.now() - 30_000);
    const action = await prisma.claimAction.create({
      data: {
        claimId: claim.id,
        category: "insurer_follow_up",
        title: "Chase insurer",
        status: "active",
        requiresApproval: false,
        approvedAt: new Date(),
        responsiblePartyId: party.id,
        nextReminderAt,
        reminderEnabled: true,
        reminderCount: 0,
        dedupeKey: `test-reminder-tick-${claim.id}`,
      },
    });

    await runReminderTick(new Date());

    const attempt = await prisma.claimAutoCallAttempt.findFirst({
      where: { claimId: claim.id, actionId: action.id },
    });
    expect(attempt).not.toBeNull();
    expect(attempt?.idempotencyKey).toBe(`auto-reminder:${action.id}:${nextReminderAt.toISOString()}`);
    // The tick inside runReminderTick already initiated it.
    expect(["queued", "initiating", "reserved", "requested"]).toContain(attempt?.status);
    const updated = await prisma.claimAction.findUnique({ where: { id: action.id } });
    expect(updated?.reminderCount).toBe(1);
  });
});

describe("stale attempt recovery", () => {
  it("an old initiating attempt without a provider SID becomes unknown", async () => {
    const { owner, claim, party } = await fixture();
    const stale = await prisma.claimAutoCallAttempt.create({
      data: {
        claimId: claim.id,
        ownerId: owner.id,
        partyId: party.id,
        source: "copilot",
        idempotencyKey: `stale-${claim.id}`,
        status: "initiating",
        startedAt: new Date(Date.now() - 20 * 60_000),
      },
    });

    await runAutoCallTick(new Date());
    const after = await prisma.claimAutoCallAttempt.findUnique({ where: { id: stale.id } });
    expect(after?.status).toBe("unknown");
    expect(after?.lastError).toMatch(/stale/i);
    expect(mocks.dialContact).not.toHaveBeenCalled();
  });
});
