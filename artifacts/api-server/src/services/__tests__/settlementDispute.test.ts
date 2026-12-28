import { describe, expect, it, vi, beforeEach } from "vitest";

const { tx, prisma, recordClaimEvent } = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    workflowInstance: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    workflowInstanceStep: { update: vi.fn() },
    workflowStep: { findMany: vi.fn() },
    claim: { findUnique: vi.fn(), update: vi.fn() },
    claimDispute: { findFirst: vi.fn() },
  };
  return {
    tx,
    recordClaimEvent: vi.fn(async () => ({})),
    prisma: { $transaction: vi.fn((fn: any) => fn(tx)) },
  };
});

vi.mock("@workspace/db-prisma", () => ({ prisma, Prisma: {} }));
vi.mock("../workflows/slaManager", () => ({
  startSLA: vi.fn(async () => ({})),
  completeSLAsForStep: vi.fn(async () => 0),
}));
vi.mock("../events/claimEvents", () => ({ recordClaimEvent }));

import { processWorkflowEvent } from "../workflows/workflowEngine";
import { startSLA } from "../workflows/slaManager";

const REIMBURSEMENT_DEF = [
  { id: "d5", stepCode: "insurer_acknowledgement", name: "Ack", sequence: 5, triggerType: "insurer.acknowledged", slaHours: 24 },
  { id: "d6", stepCode: "insurer_decision", name: "Decision", sequence: 6, triggerType: "insurer.decision", slaHours: 720 },
  { id: "d7", stepCode: "settlement", name: "Settlement", sequence: 7, triggerType: "settlement.received", slaHours: null },
  { id: "d8", stepCode: "dispute", name: "Dispute", sequence: 8, triggerType: "claim.dispute_opened", slaHours: 72 },
  { id: "d9", stepCode: "resolution", name: "Resolution", sequence: 9, triggerType: "claim.closed", slaHours: null },
];

function step(id: string, stepCode: string, status: string) {
  return { id, instanceId: "inst-1", stepCode, status, startedAt: status === "pending" ? null : new Date(), completedAt: status === "completed" ? new Date() : null };
}

/** Partial-settlement journey: insurer approved partially, settlement is the active step, dispute was skipped. */
function instanceAtSettlement() {
  return {
    id: "inst-1", claimId: "c1", workflowDefinitionId: "def-1",
    currentStage: "settlement", status: "active",
    steps: [
      step("s5", "insurer_acknowledgement", "completed"),
      step("s6", "insurer_decision", "completed"),
      step("s7", "settlement", "active"),
      step("s8", "dispute", "skipped"),
      step("s9", "resolution", "pending"),
    ],
  };
}

/** After dispute_opened: settlement done, dispute-resolution window active. */
function instanceAtDispute() {
  return {
    id: "inst-1", claimId: "c1", workflowDefinitionId: "def-1",
    currentStage: "dispute", status: "active",
    steps: [
      step("s5", "insurer_acknowledgement", "completed"),
      step("s6", "insurer_decision", "completed"),
      step("s7", "settlement", "completed"),
      step("s8", "dispute", "active"),
      step("s9", "resolution", "pending"),
    ],
  };
}

function sqlOf(call: unknown[]): string {
  const first = call[0] as unknown;
  return Array.isArray(first) ? first.join("") : String(first);
}

function mockInstance(inst: any) {
  tx.workflowInstance.findFirst.mockResolvedValue(inst);
  tx.workflowInstance.findUnique.mockResolvedValue(inst);
}

const DISPUTE_EVENT = {
  claimId: "c1", type: "claim.dispute_opened", source: "user" as const,
  data: { disputeId: "dsp-1", disputeType: "partial_settlement" },
};

const RESOLVED_EVENT = {
  claimId: "c1", type: "claim.dispute_resolved", source: "user" as const,
  data: { disputeId: "dsp-1", outcome: "resolved" },
};

describe("dispute opened during settlement review", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx.workflowStep.findMany.mockResolvedValue(REIMBURSEMENT_DEF);
    tx.claim.findUnique.mockResolvedValue({ status: "dispute" });
    tx.claimDispute.findFirst.mockResolvedValue({ id: "dsp-1" });
    tx.$queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = sqlOf(args);
      if (sql.includes('FROM "Claim"')) return [{ id: "c1" }];
      if (sql.includes("WorkflowInstanceStep")) return [{ status: "active" }];
      return [];
    });
  });

  it("completes settlement and activates dispute — the 72h window stays open", async () => {
    mockInstance(instanceAtSettlement());
    const result = await processWorkflowEvent(DISPUTE_EVENT);

    expect(result?.outcome).toBe("applied");
    const updates = tx.workflowInstanceStep.update.mock.calls.map((c) => c[0]);
    // Settlement review completed.
    expect(updates).toContainEqual({ where: { id: "s7" }, data: expect.objectContaining({ status: "completed" }) });
    // The skipped dispute step was revived (skipped → pending → active).
    expect(updates).toContainEqual({ where: { id: "s8" }, data: { status: "pending" } });
    expect(updates).toContainEqual({ where: { id: "s8" }, data: expect.objectContaining({ status: "active" }) });
    // The dispute step must NOT complete on dispute_opened — the SLA window
    // is still running.
    expect(updates).not.toContainEqual({ where: { id: "s8" }, data: expect.objectContaining({ status: "completed" }) });
    // Resolution stays pending — the workflow waits inside the dispute stage.
    expect(updates.find((u) => u.where.id === "s9" && u.data.status === "active")).toBeUndefined();
    // The dispute SLA (72h) was started on activation.
    expect(startSLA).toHaveBeenCalledWith(tx, expect.objectContaining({
      workflowInstanceStepId: "s8", slaHours: 72,
    }));
    expect(tx.workflowInstance.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ currentStage: "dispute" }) }),
    );
  });

  it("a second dispute_opened does not close the open dispute window", async () => {
    mockInstance(instanceAtDispute());
    const result = await processWorkflowEvent(DISPUTE_EVENT);
    expect(result?.outcome).toBe("ignored");
    expect(tx.workflowInstanceStep.update).not.toHaveBeenCalled();
  });

  it("claim.dispute_resolved completes the dispute step and activates resolution", async () => {
    mockInstance(instanceAtDispute());
    const result = await processWorkflowEvent(RESOLVED_EVENT);

    expect(result?.outcome).toBe("applied");
    const updates = tx.workflowInstanceStep.update.mock.calls.map((c) => c[0]);
    expect(updates).toContainEqual({ where: { id: "s8" }, data: expect.objectContaining({ status: "completed" }) });
    expect(updates).toContainEqual({ where: { id: "s9" }, data: expect.objectContaining({ status: "active" }) });
    expect(tx.workflowInstance.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ currentStage: "resolution" }) }),
    );
  });

  it("ignores dispute_resolved when no resolved/withdrawn dispute exists", async () => {
    mockInstance(instanceAtDispute());
    tx.claimDispute.findFirst.mockResolvedValue(null);
    const result = await processWorkflowEvent(RESOLVED_EVENT);
    expect(result?.outcome).toBe("ignored");
    expect(tx.workflowInstanceStep.update).not.toHaveBeenCalled();
  });

  it("ignores dispute_opened when no matching dispute exists", async () => {
    mockInstance(instanceAtSettlement());
    tx.claimDispute.findFirst.mockResolvedValue(null);
    const result = await processWorkflowEvent(DISPUTE_EVENT);
    expect(result?.outcome).toBe("ignored");
    expect(tx.workflowInstanceStep.update).not.toHaveBeenCalled();
  });

  it("ignores dispute_opened when the claim is not in a decision/settlement state", async () => {
    mockInstance(instanceAtSettlement());
    tx.claim.findUnique.mockResolvedValue({ status: "paid" });
    const result = await processWorkflowEvent(DISPUTE_EVENT);
    expect(result?.outcome).toBe("ignored");
    expect(tx.workflowInstanceStep.update).not.toHaveBeenCalled();
  });

  it("ignores dispute_opened at unrelated workflow stages", async () => {
    const early = instanceAtSettlement();
    early.steps = early.steps.map((s) =>
      s.stepCode === "settlement" ? { ...s, status: "pending" } :
      s.stepCode === "insurer_decision" ? { ...s, status: "active" } : s);
    early.currentStage = "insurer_decision";
    mockInstance(early);
    const result = await processWorkflowEvent(DISPUTE_EVENT);
    expect(result?.outcome).toBe("ignored");
    expect(tx.workflowInstanceStep.update).not.toHaveBeenCalled();
  });

  it("a ClaimEvent audit failure aborts the whole workflow transaction", async () => {
    mockInstance(instanceAtSettlement());
    recordClaimEvent.mockRejectedValueOnce(new Error("claim_events insert failed"));
    await expect(processWorkflowEvent(DISPUTE_EVENT)).rejects.toThrow(/claim_events insert failed/);
    // The error propagates out of prisma.$transaction — Postgres rolls back
    // the step updates, SLA changes and status transitions with it.
  });
});
