import { describe, expect, it, vi, beforeEach } from "vitest";

const { tx, prisma } = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    workflowInstance: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      findUnique: vi.fn(),
    },
    workflowInstanceStep: {
      create: vi.fn(),
      update: vi.fn(),
      findFirst: vi.fn(),
    },
    workflowStep: { findMany: vi.fn() },
    claim: { findUnique: vi.fn(), update: vi.fn() },
    insurancePolicy: { findUnique: vi.fn() },
  };
  return { tx, prisma: { $transaction: vi.fn((fn: any) => fn(tx)) } };
});

vi.mock("@workspace/db-prisma", () => ({ prisma, Prisma: {} }));
vi.mock("../workflows/workflowEvaluator", () => ({
  evaluateStepConditions: vi.fn(async () => ({ satisfied: true, details: {} })),
}));
vi.mock("../workflows/slaManager", () => ({
  startSLA: vi.fn(async () => ({})),
  completeSLAsForStep: vi.fn(async () => 0),
}));
vi.mock("../events/claimEvents", () => ({ recordClaimEvent: vi.fn(async () => ({})) }));

import { processWorkflowEvent, ensureWorkflowInstance } from "../workflows/workflowEngine";
import { evaluateStepConditions } from "../workflows/workflowEvaluator";
import { startSLA, completeSLAsForStep } from "../workflows/slaManager";

const DEF_STEPS = [
  { id: "d1", stepCode: "intake", name: "Claim intake", sequence: 1, triggerType: "claim.created", slaHours: null },
  { id: "d2", stepCode: "readiness", name: "Readiness", sequence: 2, triggerType: "readiness.completed", slaHours: 24 },
];

function instance(overrides: Record<string, unknown> = {}) {
  return {
    id: "inst-1", claimId: "c1", workflowDefinitionId: "def-1",
    currentStage: "intake", status: "active",
    steps: [
      { id: "s1", instanceId: "inst-1", stepCode: "intake", status: "active", startedAt: new Date(), completedAt: null },
      { id: "s2", instanceId: "inst-1", stepCode: "readiness", status: "pending", startedAt: null, completedAt: null },
    ],
    ...overrides,
  };
}

function sqlOf(call: unknown[]): string {
  const first = call[0] as unknown;
  if (Array.isArray(first)) return first.join("");
  return String(first);
}

describe("workflow event processing (transactional core)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx.$executeRaw.mockResolvedValue(1);
    tx.claim.findUnique.mockResolvedValue({ id: "c1", status: "draft", claimType: "reimbursement", policyId: null });
    tx.workflowStep.findMany.mockResolvedValue(DEF_STEPS);
    tx.workflowInstanceStep.update.mockResolvedValue({});
    tx.workflowInstance.update.mockResolvedValue({});
    tx.workflowInstance.findUnique.mockResolvedValue(instance());
  });

  function primeInstance(inst = instance()) {
    tx.workflowInstance.findFirst.mockResolvedValue(inst);
    // Claim row lock, then step row lock (active).
    tx.$queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = sqlOf(args);
      if (sql.includes('FROM "Claim"')) return [{ id: "c1" }];
      if (sql.includes("WorkflowInstanceStep")) return [{ status: "active" }];
      return [];
    });
  }

  it("matching event completes the active step, activates the next and starts its SLA", async () => {
    primeInstance();
    const result = await processWorkflowEvent({ claimId: "c1", type: "claim.created", source: "system" });
    expect(result).not.toBeNull();
    expect(tx.workflowInstanceStep.update).toHaveBeenCalledWith({
      where: { id: "s1" },
      data: expect.objectContaining({ status: "completed" }),
    });
    expect(tx.workflowInstanceStep.update).toHaveBeenCalledWith({
      where: { id: "s2" },
      data: expect.objectContaining({ status: "active" }),
    });
    expect(completeSLAsForStep).toHaveBeenCalledWith("s1", tx);
    expect(startSLA).toHaveBeenCalledWith(tx, expect.objectContaining({ claimId: "c1", workflowInstanceStepId: "s2", slaHours: 24 }));
    expect(tx.workflowInstance.update).toHaveBeenCalledWith({
      where: { id: "inst-1" },
      data: { currentStage: "readiness" },
    });
    // intake → readiness claim status transition applied deterministically.
    expect(tx.claim.update).toHaveBeenCalledWith({ where: { id: "c1" }, data: { status: "readiness" } });
  });

  it("a non-matching event leaves the workflow untouched", async () => {
    primeInstance();
    await processWorkflowEvent({ claimId: "c1", type: "settlement.received", source: "integration" });
    expect(tx.workflowInstanceStep.update).not.toHaveBeenCalled();
    expect(tx.workflowInstance.update).not.toHaveBeenCalled();
    expect(evaluateStepConditions).not.toHaveBeenCalled();
  });

  it("unsatisfied completion conditions block progression", async () => {
    primeInstance();
    vi.mocked(evaluateStepConditions).mockResolvedValueOnce({ satisfied: false, details: {} });
    await processWorkflowEvent({ claimId: "c1", type: "claim.created", source: "system" });
    expect(tx.workflowInstanceStep.update).not.toHaveBeenCalled();
  });

  it("a retried event cannot complete an already-completed step twice", async () => {
    primeInstance();
    tx.$queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = sqlOf(args);
      if (sql.includes('FROM "Claim"')) return [{ id: "c1" }];
      if (sql.includes("WorkflowInstanceStep")) return [{ status: "completed" }];
      return [];
    });
    await processWorkflowEvent({ claimId: "c1", type: "claim.created", source: "system" });
    // Step was marked completed by the first delivery — the locked re-check
    // short-circuits before any mutation.
    expect(tx.workflowInstanceStep.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "completed" }) }),
    );
  });

  it("unknown claim id returns null without mutating anything", async () => {
    tx.$queryRaw.mockResolvedValue([]);
    const result = await processWorkflowEvent({ claimId: "ghost", type: "claim.created", source: "system" });
    expect(result).toBeNull();
    expect(tx.workflowInstance.findFirst).not.toHaveBeenCalled();
  });
});

describe("ensureWorkflowInstance concurrency", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the existing active instance without creating a duplicate", async () => {
    const existing = instance();
    tx.$executeRaw.mockResolvedValue(1); // claim row lock
    tx.workflowInstance.findFirst.mockResolvedValue(existing);
    const result = await ensureWorkflowInstance("c1");
    expect(result).toBe(existing);
    expect(tx.workflowInstance.create).not.toHaveBeenCalled();
    expect(tx.workflowInstanceStep.create).not.toHaveBeenCalled();
  });
});
