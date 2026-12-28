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

const REIMBURSEMENT_DEF = [
  { id: "d1", stepCode: "intake", name: "Claim intake", sequence: 1, triggerType: "claim.created", slaHours: null },
  { id: "d2", stepCode: "readiness", name: "Readiness", sequence: 2, triggerType: "readiness.completed", slaHours: 24 },
  { id: "d3", stepCode: "document_collection", name: "Docs", sequence: 3, triggerType: "evidence.all_verified", slaHours: null },
  { id: "d4", stepCode: "submission_prep", name: "Submission prep", sequence: 4, triggerType: "claim.submitted", slaHours: null },
  { id: "d5", stepCode: "insurer_acknowledgement", name: "Ack", sequence: 5, triggerType: "insurer.acknowledged", slaHours: 24 },
  { id: "d6", stepCode: "insurer_decision", name: "Decision", sequence: 6, triggerType: "insurer.decision", slaHours: 720 },
  { id: "d7", stepCode: "settlement", name: "Settlement", sequence: 7, triggerType: "settlement.received", slaHours: null },
  { id: "d8", stepCode: "dispute", name: "Dispute", sequence: 8, triggerType: "claim.dispute_opened", slaHours: 72 },
  { id: "d9", stepCode: "resolution", name: "Resolution", sequence: 9, triggerType: "claim.closed", slaHours: null },
];

function step(id: string, stepCode: string, status: string) {
  return { id, instanceId: "inst-1", stepCode, status, startedAt: status === "pending" ? null : new Date(), completedAt: status === "completed" ? new Date() : null };
}

/** Instance parked at insurer_acknowledgement — decision hasn't arrived yet. */
function instanceAtAck() {
  return {
    id: "inst-1", claimId: "c1", workflowDefinitionId: "def-1",
    currentStage: "insurer_acknowledgement", status: "active",
    steps: [
      step("s1", "intake", "completed"),
      step("s2", "readiness", "completed"),
      step("s3", "document_collection", "completed"),
      step("s4", "submission_prep", "completed"),
      step("s5", "insurer_acknowledgement", "active"),
      step("s6", "insurer_decision", "pending"),
      step("s7", "settlement", "pending"),
      step("s8", "dispute", "pending"),
      step("s9", "resolution", "pending"),
    ],
  };
}

function sqlOf(call: unknown[]): string {
  const first = call[0] as unknown;
  return Array.isArray(first) ? first.join("") : String(first);
}

describe("out-of-order insurer decision", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx.workflowInstance.findFirst.mockResolvedValue(instanceAtAck());
    tx.workflowInstance.findUnique.mockResolvedValue(instanceAtAck());
    tx.workflowStep.findMany.mockResolvedValue(REIMBURSEMENT_DEF);
    tx.claim.findUnique.mockResolvedValue({ status: "under_review" });
    tx.$queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = sqlOf(args);
      if (sql.includes('FROM "Claim"')) return [{ id: "c1" }];
      if (sql.includes("WorkflowInstanceStep")) return [{ status: "active" }];
      return [];
    });
  });

  it("an insurer.decision arriving during acknowledgement completes BOTH steps exactly once", async () => {
    const result = await processWorkflowEvent({
      claimId: "c1", type: "insurer.decision", source: "integration",
      data: { decision: "approved", integrationId: "int-1" },
    });

    const updates = tx.workflowInstanceStep.update.mock.calls.map((c) => c[0]);
    // Ack completed, decision completed, settlement activated, dispute skipped.
    expect(updates).toContainEqual({ where: { id: "s5" }, data: expect.objectContaining({ status: "completed" }) });
    expect(updates).toContainEqual({ where: { id: "s6" }, data: expect.objectContaining({ status: "completed" }) });
    expect(updates).toContainEqual({ where: { id: "s7" }, data: expect.objectContaining({ status: "active" }) });
    expect(updates).toContainEqual({ where: { id: "s8" }, data: { status: "skipped" } });
    // Settlement must NOT also be completed — only activated.
    expect(updates.filter((u) => u.where.id === "s7" && u.data.status === "completed")).toHaveLength(0);
    // currentStage advanced to settlement.
    expect(tx.workflowInstance.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ currentStage: "settlement" }) }),
    );
    expect(result).toBeTruthy();
  });

  it("a repeated identical decision does not re-complete steps", async () => {
    // After the first event the active step is settlement — a second
    // insurer.decision no longer matches any trigger and is a no-op.
    const afterFirst = instanceAtAck();
    afterFirst.steps = afterFirst.steps.map((s) =>
      s.stepCode === "insurer_acknowledgement" ? { ...s, status: "completed" } :
      s.stepCode === "insurer_decision" ? { ...s, status: "completed" } :
      s.stepCode === "settlement" ? { ...s, status: "active" } :
      s.stepCode === "dispute" ? { ...s, status: "skipped" } : s);
    afterFirst.currentStage = "settlement";
    tx.workflowInstance.findFirst.mockResolvedValue(afterFirst);

    await processWorkflowEvent({
      claimId: "c1", type: "insurer.decision", source: "integration",
      data: { decision: "approved" },
    });
    expect(tx.workflowInstanceStep.update).not.toHaveBeenCalled();
  });

  it("does not skip readiness/document/submission steps", async () => {
    // Decision arriving while still at submission_prep is NOT the special
    // case — it must be ignored like any other out-of-order event.
    const early = instanceAtAck();
    early.steps = early.steps.map((s) =>
      s.stepCode === "submission_prep" ? { ...s, status: "active" } :
      s.stepCode === "insurer_acknowledgement" ? { ...s, status: "pending" } : s);
    early.currentStage = "submission_prep";
    tx.workflowInstance.findFirst.mockResolvedValue(early);

    await processWorkflowEvent({
      claimId: "c1", type: "insurer.decision", source: "integration",
      data: { decision: "approved" },
    });
    expect(tx.workflowInstanceStep.update).not.toHaveBeenCalled();
  });
});
