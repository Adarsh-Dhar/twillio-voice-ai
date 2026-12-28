import { describe, expect, it, vi, beforeEach } from "vitest";

const { sLAClock, notificationOutbox } = vi.hoisted(() => ({
  sLAClock: { update: vi.fn() },
  notificationOutbox: { upsert: vi.fn() },
}));

const breachedRows = vi.hoisted(() => ({ current: [] as any[] }));

vi.mock("@workspace/db-prisma", () => ({
  prisma: {
    $transaction: vi.fn(async (fn: any) => fn({
      $queryRaw: vi.fn(async () => breachedRows.current),
      sLAClock,
    })),
    notificationOutbox,
  },
}));
vi.mock("../events/claimEvents", () => ({ recordClaimEvent: vi.fn(async () => ({})) }));
vi.mock("../workflows/escalationEngine", () => ({
  prepareEscalations: vi.fn(async () => ({ proposed: 0, candidates: [] })),
}));

import { runSLATick } from "../workflows/slaWorker";

describe("SLA monitoring worker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    breachedRows.current = [];
    notificationOutbox.upsert.mockResolvedValue({});
  });

  it("does nothing when no clocks are overdue", async () => {
    expect(await runSLATick()).toBe(0);
    expect(sLAClock.update).not.toHaveBeenCalled();
    expect(notificationOutbox.upsert).not.toHaveBeenCalled();
  });

  it("marks overdue clocks breached, notifies the owner and prepares escalations", async () => {
    breachedRows.current = [{
      id: "sla-1", claimId: "c1", label: "Insurer review",
      dueAt: new Date(Date.now() - 3600_000), ownerId: "owner-1",
    }];
    sLAClock.update.mockResolvedValue({});
    const count = await runSLATick();
    expect(count).toBe(1);
    expect(sLAClock.update).toHaveBeenCalledWith({
      where: { id: "sla-1" },
      data: { status: "breached", completedAt: expect.any(Date) },
    });
    expect(notificationOutbox.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { dedupeKey: "sla-breach:sla-1" },
      create: expect.objectContaining({
        ownerId: "owner-1",
        claimId: "c1",
        kind: "sla_breach",
      }),
    }));
  });
});
