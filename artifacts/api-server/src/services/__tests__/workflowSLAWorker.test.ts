import { describe, expect, it, vi, beforeEach } from "vitest";

const { sLAClock, notificationOutbox } = vi.hoisted(() => ({
  sLAClock: { updateMany: vi.fn() },
  notificationOutbox: { upsert: vi.fn() },
}));

const breachedRows = vi.hoisted(() => ({ current: [] as any[] }));

vi.mock("@workspace/db-prisma", () => ({
  prisma: {
    $transaction: vi.fn(async (fn: any) => fn({
      $queryRaw: vi.fn(async () => breachedRows.current),
      sLAClock,
      notificationOutbox,
    })),
    notificationOutbox,
  },
}));
vi.mock("../events/claimEvents", () => ({ recordClaimEvent: vi.fn(async () => ({})) }));
vi.mock("../workflows/escalationEngine", () => ({
  prepareEscalations: vi.fn(async () => ({ proposed: 0, candidates: [] })),
}));

import { runSLATick } from "../workflows/slaWorker";
import { recordClaimEvent } from "../events/claimEvents";
import { prepareEscalations } from "../workflows/escalationEngine";

describe("SLA monitoring worker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    breachedRows.current = [];
    notificationOutbox.upsert.mockResolvedValue({});
    sLAClock.updateMany.mockResolvedValue({ count: 1 });
  });

  it("does nothing when no clocks are overdue", async () => {
    expect(await runSLATick()).toBe(0);
    expect(sLAClock.updateMany).not.toHaveBeenCalled();
    expect(notificationOutbox.upsert).not.toHaveBeenCalled();
  });

  it("marks overdue clocks breached, notifies the owner and prepares escalations", async () => {
    breachedRows.current = [{
      id: "sla-1", claimId: "c1", label: "Insurer review",
      dueAt: new Date(Date.now() - 3600_000), ownerId: "owner-1",
    }];
    const count = await runSLATick();
    expect(count).toBe(1);
    expect(sLAClock.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "sla-1", status: "running" }),
      data: { status: "breached", completedAt: expect.any(Date) },
    }));
    // Notification is written inside the same transaction.
    expect(notificationOutbox.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { dedupeKey: "sla-breach:sla-1" },
      create: expect.objectContaining({
        ownerId: "owner-1",
        claimId: "c1",
        kind: "sla_breach",
      }),
    }));
    expect(recordClaimEvent).toHaveBeenCalled();
    expect(prepareEscalations).toHaveBeenCalledWith("c1", "owner-1");
  });

  it("skips clocks another worker already transitioned", async () => {
    breachedRows.current = [{
      id: "sla-2", claimId: "c1", label: null,
      dueAt: new Date(Date.now() - 1000), ownerId: "owner-1",
    }];
    sLAClock.updateMany.mockResolvedValue({ count: 0 });
    expect(await runSLATick()).toBe(0);
    expect(notificationOutbox.upsert).not.toHaveBeenCalled();
    expect(recordClaimEvent).not.toHaveBeenCalled();
  });
});
