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

const CASHLESS_DEF = [
  { id: "d1", stepCode: "intake", name: "Claim intake", sequence: 1, triggerType: "claim.created", slaHours: null },
  { id: "d2", stepCode: "pre_authorization", name: "Pre-authorization", sequence: 2, triggerType: "preauth.received", slaHours: 24 },
  { id: "d3", stepCode: "treatment", name: "Treatment", sequence: 3, triggerType: "treatment.completed", slaHours: null },
  { id: "d4", stepCode: "submission", name: "Submission", sequence: 4, triggerType: "claim.submitted", slaHours: null },
];

function instanceAtPreAuth() {
  return {
    id: "inst-1", claimId: "c1", workflowDefinitionId: "def-1",
    currentStage: "pre_authorization", status: "active",
    steps: [
      { id: "s1", instanceId: "inst-1", stepCode: "intake", status: "completed", startedAt: new Date(), completedAt: new Date() },
      { id: "s2", instanceId: "inst-1", stepCode: "pre_authorization", status: "active", startedAt: new Date(), completedAt: null },
      { id: "s3", instanceId: "inst-1", stepCode: "treatment", status: "pending", startedAt: null, completedAt: null },
      { id: "s4", instanceId: "inst-1", stepCode: "submission", status: "pending", startedAt: null, completedAt: null },
    ],
  };
}

function sqlOf(call: unknown[]): string {
  const first = call[0] as unknown;
  return Array.isArray(first) ? first.join("") : String(first);
}

describe("pre-authorization outcomes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx.workflowInstance.findFirst.mockResolvedValue(instanceAtPreAuth());
    tx.workflowInstance.findUnique.mockResolvedValue(instanceAtPreAuth());
    tx.workflowStep.findMany.mockResolvedValue(CASHLESS_DEF);
    tx.claim.findUnique.mockResolvedValue({ status: "draft" });
    tx.$queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = sqlOf(args);
      if (sql.includes('FROM "Claim"')) return [{ id: "c1" }];
      if (sql.includes("WorkflowInstanceStep")) return [{ status: "active" }];
      return [];
    });
  });

  it("approved pre-authorization completes the step and activates treatment", async () => {
    await processWorkflowEvent({
      claimId: "c1", type: "preauth.received", source: "user",
      data: { status: "approved", reference: "PA-1" },
    });
    expect(tx.workflowInstanceStep.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "s2" }, data: expect.objectContaining({ status: "completed" }) }),
    );
    expect(tx.workflowInstanceStep.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "s3" }, data: expect.objectContaining({ status: "active" }) }),
    );
  });

  it.each(["pending", "rejected"])("%s pre-authorization does NOT advance to treatment", async (status) => {
    await processWorkflowEvent({
      claimId: "c1", type: "preauth.received", source: "user",
      data: { status, reference: "PA-2" },
    });
    // Defensive engine guard: no step may be completed or activated.
    expect(tx.workflowInstanceStep.update).not.toHaveBeenCalled();
    expect(tx.workflowInstance.update).not.toHaveBeenCalled();
  });

  it("a rejected pre-authorization never advances even if retried", async () => {
    await processWorkflowEvent({
      claimId: "c1", type: "preauth.received", source: "user",
      data: { status: "rejected" },
    });
    await processWorkflowEvent({
      claimId: "c1", type: "preauth.received", source: "user",
      data: { status: "rejected" },
    });
    expect(tx.workflowInstanceStep.update).not.toHaveBeenCalled();
  });
});
