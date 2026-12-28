import { describe, expect, it, vi, beforeEach } from "vitest";

const { tx, prisma } = vi.hoisted(() => {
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
  return { tx, prisma: { $transaction: vi.fn((fn: any) => fn(tx)) } };
});

vi.mock("@workspace/db-prisma", () => ({ prisma, Prisma: {} }));
vi.mock("../workflows/slaManager", () => ({
  startSLA: vi.fn(async () => ({})),
  completeSLAsForStep: vi.fn(async () => 0),
}));
vi.mock("../events/claimEvents", () => ({ recordClaimEvent: vi.fn(async () => ({})) }));

import { processWorkflowEvent } from "../workflows/workflowEngine";
import { canTransition } from "../workflows/workflowTransitions";
import { WORKFLOW_EVENTS, isWorkflowEventType } from "../workflows/workflowEventTypes";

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

function instanceAt(stage: string, statuses: Record<string, string>) {
  return {
    id: "inst-1", claimId: "c1", workflowDefinitionId: "def-1",
    currentStage: stage, status: "active",
    steps: Object.entries(statuses).map(([code, st]) => step(`s-${code}`, code, st)),
  };
}

const AT_DECISION = () => instanceAt("insurer_decision", {
  insurer_acknowledgement: "completed",
  insurer_decision: "active",
  settlement: "pending",
  dispute: "pending",
  resolution: "pending",
});

const AT_DISPUTE = () => instanceAt("dispute", {
  insurer_acknowledgement: "completed",
  insurer_decision: "completed",
  settlement: "skipped",
  dispute: "active",
  resolution: "pending",
});

function sqlOf(call: unknown[]): string {
  const first = call[0] as unknown;
  return Array.isArray(first) ? first.join("") : String(first);
}

function mockInstance(inst: any) {
  tx.workflowInstance.findFirst.mockResolvedValue(inst);
  tx.workflowInstance.findUnique.mockResolvedValue(inst);
}

describe("insurer decision branches", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx.workflowStep.findMany.mockResolvedValue(REIMBURSEMENT_DEF);
    tx.claim.findUnique.mockResolvedValue({ status: "under_review" });
    tx.claimDispute.findFirst.mockResolvedValue({ id: "dsp-1" });
    tx.$queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = sqlOf(args);
      if (sql.includes('FROM "Claim"')) return [{ id: "c1" }];
      if (sql.includes("WorkflowInstanceStep")) return [{ status: "active" }];
      return [];
    });
  });

  it.each(["approved", "partially_approved"])("%s activates settlement and skips dispute", async (decision) => {
    mockInstance(AT_DECISION());
    await processWorkflowEvent({
      claimId: "c1", type: "insurer.decision", source: "integration",
      data: { decision },
    });
    const updates = tx.workflowInstanceStep.update.mock.calls.map((c) => c[0]);
    expect(updates).toContainEqual({ where: { id: "s-insurer_decision" }, data: expect.objectContaining({ status: "completed" }) });
    expect(updates).toContainEqual({ where: { id: "s-settlement" }, data: expect.objectContaining({ status: "active" }) });
    expect(updates).toContainEqual({ where: { id: "s-dispute" }, data: { status: "skipped" } });
    // Resolution stays pending — it is NOT skipped on the happy path.
    expect(updates.find((u) => u.where.id === "s-resolution")).toBeUndefined();
  });

  it("rejected skips settlement and activates dispute — never waits for payment", async () => {
    mockInstance(AT_DECISION());
    tx.claim.findUnique.mockResolvedValue({ status: "under_review" });
    await processWorkflowEvent({
      claimId: "c1", type: "insurer.decision", source: "integration",
      data: { decision: "rejected" },
    });
    const updates = tx.workflowInstanceStep.update.mock.calls.map((c) => c[0]);
    expect(updates).toContainEqual({ where: { id: "s-settlement" }, data: { status: "skipped" } });
    expect(updates).toContainEqual({ where: { id: "s-dispute" }, data: expect.objectContaining({ status: "active" }) });
    expect(updates.find((u) => u.where.id === "s-settlement" && u.data.status === "active")).toBeUndefined();
  });

  it("claim.dispute_opened completes the dispute step and activates resolution", async () => {
    mockInstance(AT_DISPUTE());
    await processWorkflowEvent({
      claimId: "c1", type: "claim.dispute_opened", source: "user",
      data: { disputeId: "dsp-1" },
    });
    const updates = tx.workflowInstanceStep.update.mock.calls.map((c) => c[0]);
    expect(updates).toContainEqual({ where: { id: "s-dispute" }, data: expect.objectContaining({ status: "completed" }) });
    expect(updates).toContainEqual({ where: { id: "s-resolution" }, data: expect.objectContaining({ status: "active" }) });
  });

  it("claim.dispute_resolved completes an open dispute step and activates resolution", async () => {
    mockInstance(AT_DISPUTE());
    tx.claim.findUnique.mockResolvedValue({ status: "dispute" });
    await processWorkflowEvent({
      claimId: "c1", type: "claim.dispute_resolved", source: "user",
      data: { disputeId: "dsp-1", outcome: "resolved" },
    });
    const updates = tx.workflowInstanceStep.update.mock.calls.map((c) => c[0]);
    expect(updates).toContainEqual({ where: { id: "s-dispute" }, data: expect.objectContaining({ status: "completed" }) });
    expect(updates).toContainEqual({ where: { id: "s-resolution" }, data: expect.objectContaining({ status: "active" }) });
  });

  it("claim.dispute_resolved is ignored when the dispute is not resolved/withdrawn", async () => {
    mockInstance(AT_DISPUTE());
    tx.claimDispute.findFirst.mockResolvedValue(null);
    const result = await processWorkflowEvent({
      claimId: "c1", type: "claim.dispute_resolved", source: "user",
      data: { disputeId: "dsp-1", outcome: "resolved" },
    });
    expect(result?.outcome).toBe("ignored");
    expect(tx.workflowInstanceStep.update).not.toHaveBeenCalled();
  });

  it("claim.closed terminates the workflow from the dispute stage, skipping resolution", async () => {
    mockInstance(AT_DISPUTE());
    tx.claim.findUnique.mockResolvedValue({ status: "rejected" });
    await processWorkflowEvent({
      claimId: "c1", type: "claim.closed", source: "user",
    });
    const updates = tx.workflowInstanceStep.update.mock.calls.map((c) => c[0]);
    expect(updates).toContainEqual({ where: { id: "s-dispute" }, data: expect.objectContaining({ status: "completed" }) });
    expect(updates).toContainEqual({ where: { id: "s-resolution" }, data: { status: "skipped" } });
    expect(tx.workflowInstance.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "completed" }) }),
    );
  });

  it("dispute lifecycle events are trusted workflow event types", () => {
    expect(WORKFLOW_EVENTS).toContain("claim.dispute_opened");
    expect(isWorkflowEventType("claim.dispute_opened")).toBe(true);
    expect(WORKFLOW_EVENTS).toContain("claim.dispute_resolved");
    expect(isWorkflowEventType("claim.dispute_resolved")).toBe(true);
  });
});

describe("integration status transitions", () => {
  it("trusted integration events may transition to approved/partially_approved/rejected", () => {
    for (const to of ["approved", "partially_approved", "rejected"] as const) {
      expect(canTransition("under_review", to, "integration").allowed).toBe(true);
      expect(canTransition("submitted", to, "integration").allowed).toBe(true);
    }
  });

  it("untrusted sources still cannot force insurer decisions", () => {
    expect(canTransition("under_review", "approved", "attacker").allowed).toBe(false);
    expect(canTransition("under_review", "rejected", "attacker").allowed).toBe(false);
  });
});
