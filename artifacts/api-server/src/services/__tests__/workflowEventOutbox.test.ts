import { describe, expect, it, vi, beforeEach } from "vitest";

const { outbox } = vi.hoisted(() => ({
  outbox: {
    create: vi.fn(),
    findUnique: vi.fn(),
  },
}));

vi.mock("@workspace/db-prisma", () => ({
  prisma: { workflowEventOutbox: outbox },
  Prisma: {
    PrismaClientKnownRequestError: class extends Error {
      code: string;
      constructor(code: string) { super(code); this.code = code; }
    },
  },
}));

const db = { workflowEventOutbox: outbox } as any;

import { enqueueWorkflowEvent } from "../workflows/workflowEventService";
import { isWorkflowEventSource, isWorkflowEventType, WORKFLOW_EVENTS } from "../workflows/workflowEventTypes";

describe("workflow event outbox producer", () => {
  beforeEach(() => vi.clearAllMocks());

  it("only trusted event types are accepted", () => {
    for (const t of WORKFLOW_EVENTS) expect(isWorkflowEventType(t)).toBe(true);
    expect(isWorkflowEventType("verified")).toBe(false);
    expect(isWorkflowEventType("claim.hacked")).toBe(false);
    expect(isWorkflowEventType("")).toBe(false);
  });

  it("only known sources are accepted", () => {
    for (const s of ["system", "integration", "verified", "user"]) {
      expect(isWorkflowEventSource(s)).toBe(true);
    }
    expect(isWorkflowEventSource("policyholder")).toBe(false);
    expect(isWorkflowEventSource("")).toBe(false);
  });

  it("rejects unknown event types before touching the database", async () => {
    await expect(enqueueWorkflowEvent(db, {
      claimId: "c1", type: "verified", source: "user", idempotencyKey: "k",
    })).rejects.toThrow(/Unknown workflow event type/);
    expect(outbox.create).not.toHaveBeenCalled();
  });

  it("rejects unknown sources", async () => {
    await expect(enqueueWorkflowEvent(db, {
      claimId: "c1", type: "claim.created", source: "attacker" as any, idempotencyKey: "k",
    })).rejects.toThrow(/Unknown workflow event source/);
  });

  it("requires an idempotency key", async () => {
    await expect(enqueueWorkflowEvent(db, {
      claimId: "c1", type: "claim.created", source: "system", idempotencyKey: "",
    })).rejects.toThrow(/idempotencyKey/);
  });

  it("writes the event with derived source and payload", async () => {
    outbox.create.mockResolvedValue({ id: "o1" });
    const row = await enqueueWorkflowEvent(db, {
      claimId: "c1",
      type: "insurer.decision",
      source: "integration",
      idempotencyKey: "insurer.decision:c1:int1:EXT1:approved",
      payload: { settlementAmount: "100" },
    });
    expect(row).toEqual({ id: "o1" });
    expect(outbox.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        claimId: "c1",
        eventType: "insurer.decision",
        source: "integration",
        idempotencyKey: "insurer.decision:c1:int1:EXT1:approved",
      }),
    });
  });

  it("duplicate idempotency keys resolve to the existing row (P2002)", async () => {
    const { Prisma } = await import("@workspace/db-prisma");
    outbox.create.mockRejectedValue(new (Prisma as any).PrismaClientKnownRequestError("P2002"));
    outbox.findUnique.mockResolvedValue({ id: "existing" });
    const row = await enqueueWorkflowEvent(db, {
      claimId: "c1", type: "claim.closed", source: "user", idempotencyKey: "dup",
    });
    expect(row).toEqual({ id: "existing" });
    expect(outbox.findUnique).toHaveBeenCalledWith({ where: { idempotencyKey: "dup" } });
  });
});
