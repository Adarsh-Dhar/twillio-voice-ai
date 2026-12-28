import { describe, expect, it, vi, beforeEach } from "vitest";

const { tx, prisma } = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    workflowInstance: {
      findFirst: vi.fn(),
      update: vi.fn(),
      findUnique: vi.fn(),
    },
    workflowInstanceStep: {
      update: vi.fn(),
      findFirst: vi.fn(),
    },
    workflowStep: { findMany: vi.fn() },
    claim: { findUnique: vi.fn(), update: vi.fn() },
    claimReadinessAssessment: { findFirst: vi.fn() },
    claimEvidenceRequirement: { count: vi.fn() },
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

const DEF_STEPS = [
  { id: "d1", stepCode: "intake", name: "Claim intake", sequence: 1, triggerType: "claim.created", slaHours: null },
  { id: "d2", stepCode: "readiness", name: "Readiness", sequence: 2, triggerType: "readiness.completed", slaHours: 24 },
];

function instance() {
  return {
    id: "inst-1", claimId: "c1", workflowDefinitionId: "def-1",
    currentStage: "readiness", status: "active",
    steps: [
      { id: "s1", instanceId: "inst-1", stepCode: "intake", status: "completed", startedAt: new Date(), completedAt: new Date() },
      { id: "s2", instanceId: "inst-1", stepCode: "readiness", status: "active", startedAt: new Date(), completedAt: null },
    ],
  };
}

function sqlOf(call: unknown[]): string {
  const first = call[0] as unknown;
  return Array.isArray(first) ? first.join("") : String(first);
}

describe("readiness workflow gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx.workflowInstance.findFirst.mockResolvedValue(instance());
    tx.workflowStep.findMany.mockResolvedValue(DEF_STEPS);
    tx.$queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = sqlOf(args);
      if (sql.includes('FROM "Claim"')) return [{ id: "c1" }];
      if (sql.includes("WorkflowInstanceStep")) return [{ status: "active" }];
      return [];
    });
  });

  it("a non-ready readiness.completed event does not advance the workflow", async () => {
    for (const status of ["needs_attention", "not_ready"]) {
      vi.clearAllMocks();
      tx.workflowInstance.findFirst.mockResolvedValue(instance());
      tx.workflowStep.findMany.mockResolvedValue(DEF_STEPS);
      tx.$queryRaw.mockImplementation(async (...args: unknown[]) => {
        const sql = sqlOf(args);
        if (sql.includes('FROM "Claim"')) return [{ id: "c1" }];
        return [];
      });
      await processWorkflowEvent({
        claimId: "c1", type: "readiness.completed", source: "system",
        data: { readinessStatus: status },
      });
      expect(tx.workflowInstanceStep.update).not.toHaveBeenCalled();
      expect(tx.workflowInstance.update).not.toHaveBeenCalled();
    }
  });

  it("a ready readiness.completed event still advances the step", async () => {
    tx.workflowInstanceStep.update.mockResolvedValue({});
    tx.workflowInstance.update.mockResolvedValue({});
    tx.workflowInstance.findUnique.mockResolvedValue(instance());
    await processWorkflowEvent({
      claimId: "c1", type: "readiness.completed", source: "system",
      data: { readinessStatus: "ready" },
    });
    expect(tx.workflowInstanceStep.update).toHaveBeenCalledWith({
      where: { id: "s2" },
      data: expect.objectContaining({ status: "completed" }),
    });
  });
});
