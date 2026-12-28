import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@workspace/db-prisma";
import {
  proposeClaimAction,
  approveClaimAction,
  completeClaimAction,
  cancelClaimAction,
  listClaimActions,
} from "../actions/actionService";
import { runReminderTick } from "../actions/claimReminderWorker";
import { extractProposedActions } from "../actions/actionExtractor";
import type { ClaimAnalysis } from "../claimmate";

const runId = `t-actions-${Date.now()}`;
const created = { accounts: [] as string[], claims: [] as string[] };
let seq = 0;

async function fixture() {
  const id = `${runId}-${++seq}`;
  const owner = await prisma.account.create({ data: { email: `${id}-o@example.com`, name: "Owner" } });
  const insurer = await prisma.account.create({
    data: { email: `${id}-i@example.com`, name: "Insurer", isService: true, ownerId: owner.id },
  });
  const claim = await prisma.claim.create({ data: { ownerId: owner.id, contactId: insurer.id } });
  created.accounts.push(owner.id, insurer.id);
  created.claims.push(claim.id);
  return { owner, insurer, claim };
}

afterAll(async () => {
  await prisma.notificationOutbox.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimAction.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimParty.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimEvent.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claim.deleteMany({ where: { id: { in: created.claims } } });
  await prisma.account.deleteMany({ where: { id: { in: created.accounts } } });
});

describe("claim actions", () => {
  it("AI proposals stay proposed; approval activates; completion clears reminders", async () => {
    const { owner, claim } = await fixture();
    const { action, created: wasCreated } = await proposeClaimAction({
      claimId: claim.id, title: "Submit hospital bill", category: "document_submission",
      sourceType: "document", actorId: owner.id,
    });
    expect(wasCreated).toBe(true);
    expect(action.status).toBe("proposed");
    expect(action.nextReminderAt).toBeNull();

    const approved = await approveClaimAction(action.id, claim.id, owner.id);
    expect(approved?.action.status).toBe("active");
    expect(approved?.action.approvedBy).toBe(owner.id);

    const done = await completeClaimAction(action.id, claim.id, owner.id);
    expect(done?.action.status).toBe("completed");
    expect(done?.action.nextReminderAt).toBeNull();
    expect(done?.action.completedAt).not.toBeNull();

    const events = await prisma.claimEvent.findMany({ where: { claimId: claim.id } });
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["action_proposed", "action_approved", "action_completed"]));
  });

  it("dedupes repeated AI proposals", async () => {
    const { claim } = await fixture();
    const input = { claimId: claim.id, title: "Ask insurer for status", category: "insurer_follow_up", sourceType: "document" as const };
    const first = await proposeClaimAction(input);
    const second = await proposeClaimAction(input);
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.action.id).toBe(first.action.id);
    expect(await prisma.claimAction.count({ where: { claimId: claim.id } })).toBe(1);
  });

  it("manual actions become active immediately", async () => {
    const { owner, claim } = await fixture();
    const { action } = await proposeClaimAction({
      claimId: claim.id, title: "Call TPA", category: "other",
      requiresApproval: false, sourceType: "user", actorId: owner.id,
      dueAt: new Date(Date.now() - 60_000),
    });
    expect(action.status).toBe("active");
    expect(action.nextReminderAt).not.toBeNull();
  });

  it("cancelled actions get no reminders", async () => {
    const { owner, claim } = await fixture();
    const { action } = await proposeClaimAction({
      claimId: claim.id, title: "X", category: "other", requiresApproval: false, sourceType: "user", actorId: owner.id,
    });
    await cancelClaimAction(action.id, claim.id, owner.id);
    // Other fixtures may legitimately enqueue their own reminders; assert none for this action.
    await runReminderTick(new Date(Date.now() + 10 * 24 * 3600_000));
    await runReminderTick();
    expect(await prisma.notificationOutbox.count({ where: { actionId: action.id } })).toBe(0);
  });
});

describe("reminder worker", () => {
  it("enqueues exactly one notification per due action and never places a call", async () => {
    const { owner, claim } = await fixture();
    const past = new Date(Date.now() - 60_000);
    const { action } = await proposeClaimAction({
      claimId: claim.id, title: "Overdue follow-up", category: "insurer_follow_up",
      requiresApproval: false, sourceType: "user", actorId: owner.id, dueAt: past,
    });
    // Force the reminder due now.
    await prisma.claimAction.update({ where: { id: action.id }, data: { nextReminderAt: past } });

    const first = await runReminderTick();
    const second = await runReminderTick();
    expect(first + second).toBeGreaterThanOrEqual(1);
    expect(await prisma.notificationOutbox.count({ where: { actionId: action.id, dedupeKey: { startsWith: `action-reminder:${action.id}:` } } })).toBe(1);

    const outbox = await prisma.notificationOutbox.findFirst({ where: { actionId: action.id } });
    expect(outbox?.kind).toBe("claim_action_reminder");
    expect(outbox?.ownerId).toBe(owner.id);

    // A reminder is a notification only — no Call row may be created.
    expect(await prisma.call.count({ where: { claimId: claim.id } })).toBe(0);
  });

  it("does not duplicate reminders across concurrent workers", async () => {
    const { owner, claim } = await fixture();

    const past = new Date(Date.now() - 60_000);

    const { action } = await proposeClaimAction({
      claimId: claim.id,
      title: "Concurrent reminder test",
      category: "insurer_follow_up",
      requiresApproval: false,
      sourceType: "user",
      actorId: owner.id,
      dueAt: past,
    });

    await prisma.claimAction.update({
      where: { id: action.id },
      data: { nextReminderAt: past },
    });

    const results = await Promise.all([
      runReminderTick(new Date()),
      runReminderTick(new Date()),
    ]);

    expect(results.reduce((a, b) => a + b, 0)).toBe(1);

    const updated = await prisma.claimAction.findUnique({
      where: { id: action.id },
    });

    expect(updated?.reminderCount).toBe(1);
    expect(updated?.nextReminderAt).not.toBeNull();

    const notificationCount =
      await prisma.notificationOutbox.count({
        where: {
          actionId: action.id,
          kind: "claim_action_reminder",
        },
      });

    expect(notificationCount).toBe(1);

    expect(
      await prisma.call.count({
        where: { claimId: claim.id },
      })
    ).toBe(0);
  });
});

describe("extractProposedActions", () => {
  const base: ClaimAnalysis = {
    summary: "s", rejectionReason: null, clauses: [], missingDocuments: ["Hospital bill"],
    deadlines: ["Insurer must respond by 2026-02-01"], claimedAmount: null, offeredAmount: null,
    differences: [], questionsForInsurer: ["What is the claim status?"], appealDraft: null, nextSteps: ["Upload discharge summary"],
  };

  it("maps analysis fields to structured proposals without inventing due dates", () => {
    const actions = extractProposedActions(base);
    const cats = actions.map((a) => a.category);
    expect(cats).toContain("document_submission");
    expect(cats).toContain("insurer_follow_up");
    expect(cats).toContain("deadline");
    const deadline = actions.find((a) => a.category === "deadline")!;
    expect(deadline.dueAt).toBe("2026-02-01");
    const fuzzy = extractProposedActions({ ...base, deadlines: ["respond within 30 days"] });
    expect(fuzzy.find((a) => a.category === "deadline")?.dueAt).toBeUndefined();
  });
});

describe("listClaimActions", () => {
  it("scopes actions to the claim", async () => {
    const a = await fixture();
    const b = await fixture();
    await proposeClaimAction({ claimId: a.claim.id, title: "A", category: "other", sourceType: "user" });
    await proposeClaimAction({ claimId: b.claim.id, title: "B", category: "other", sourceType: "user" });
    const list = await listClaimActions(a.claim.id);
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe("A");
  });
});
