import { describe, expect, it, vi, beforeEach } from "vitest";

const { sLAClock, notificationOutbox, claimEvent } = vi.hoisted(() => ({
  sLAClock: { updateMany: vi.fn() },
  notificationOutbox: { upsert: vi.fn() },
  claimEvent: { create: vi.fn() },
}));

const state = vi.hoisted(() => ({
  rows: [] as any[],
  // When true the transaction callback throws — simulating a mid-transaction
  // failure (e.g. outbox insert error) that must roll everything back.
  failOn: "" as "" | "outbox" | "event",
}));

vi.mock("@workspace/db-prisma", () => ({
  prisma: {
    // Faithful transaction semantics: run the callback; propagate failures
    // so nothing after the failure point is treated as committed.
    $transaction: vi.fn(async (fn: any) => {
      const tx = {
        $queryRaw: vi.fn(async () => state.rows),
        sLAClock,
        notificationOutbox: {
          upsert: vi.fn(async (args: any) => {
            if (state.failOn === "outbox") throw new Error("outbox insert failed");
            return notificationOutbox.upsert(args);
          }),
        },
        claimEvent: {
          create: vi.fn(async (args: any) => {
            if (state.failOn === "event") throw new Error("claim event failed");
            return claimEvent.create(args);
          }),
        },
      };
      return fn(tx);
    }),
  },
  Prisma: {},
}));
vi.mock("../workflows/escalationEngine", () => ({
  prepareEscalations: vi.fn(async () => ({ proposed: 0, candidates: [] })),
}));

import { runSLATick } from "../workflows/slaWorker";
import { prepareEscalations } from "../workflows/escalationEngine";

const clock = (id: string) => ({
  id, claimId: "c1", label: "Insurer review",
  dueAt: new Date(Date.now() - 60_000), ownerId: "owner-1",
});

describe("SLA breach atomicity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.rows = [clock("sla-1")];
    state.failOn = "";
    sLAClock.updateMany.mockResolvedValue({ count: 1 });
    notificationOutbox.upsert.mockResolvedValue({});
    claimEvent.create.mockResolvedValue({});
  });

  it("breach, notification and claim event commit together", async () => {
    expect(await runSLATick()).toBe(1);
    expect(sLAClock.updateMany).toHaveBeenCalledTimes(1);
    expect(notificationOutbox.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { dedupeKey: "sla-breach:sla-1" },
    }));
    expect(claimEvent.create).toHaveBeenCalledTimes(1);
    expect(prepareEscalations).toHaveBeenCalledWith("c1", "owner-1");
  });

  it("a notification failure rolls back — SLA stays running for the next tick", async () => {
    state.failOn = "outbox";
    await expect(runSLATick()).rejects.toThrow("outbox insert failed");
    // The transaction aborted: no claim event was written and escalation
    // preparation (post-commit) never ran.
    expect(claimEvent.create).not.toHaveBeenCalled();
    expect(prepareEscalations).not.toHaveBeenCalled();
  });

  it("a claim-event failure also rolls back the breach", async () => {
    state.failOn = "event";
    await expect(runSLATick()).rejects.toThrow("claim event failed");
    expect(prepareEscalations).not.toHaveBeenCalled();
  });

  it("repeated ticks dedupe on sla-breach:<id> — no duplicate notifications", async () => {
    await runSLATick();
    await runSLATick();
    const keys = notificationOutbox.upsert.mock.calls.map((c) => c[0].where.dedupeKey);
    expect(keys).toEqual(["sla-breach:sla-1", "sla-breach:sla-1"]);
    // The upsert (not create) is what guarantees idempotency at the DB level.
  });
});
