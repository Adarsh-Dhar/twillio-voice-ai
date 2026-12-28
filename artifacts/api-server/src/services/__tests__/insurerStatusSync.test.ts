import { describe, expect, it, vi, beforeEach } from "vitest";

const { prisma, tx, getIntegrationForClaim, createAdapter, enqueueWorkflowEvent, recordClaimEvent } = vi.hoisted(() => {
  const tx = {
    externalClaimReference: { findUnique: vi.fn(), upsert: vi.fn() },
    integrationEvent: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    claimEvent: { create: vi.fn() },
  };
  return {
    tx,
    prisma: {
      $transaction: vi.fn((fn: any) => fn(tx)),
      externalClaimReference: { findFirst: vi.fn() },
      integrationEvent: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    },
    getIntegrationForClaim: vi.fn(),
    createAdapter: vi.fn(),
    enqueueWorkflowEvent: vi.fn(async (_client: any, _input: any) => ({})),
    recordClaimEvent: vi.fn(async () => ({})),
  };
});

vi.mock("@workspace/db-prisma", () => ({ prisma, Prisma: {} }));
vi.mock("../integrations/sync/integrationForClaim", () => ({ getIntegrationForClaim }));
vi.mock("../integrations/integrationRegistry", () => ({ createAdapter }));
vi.mock("../events/claimEvents", () => ({ recordClaimEvent }));
vi.mock("../workflows/workflowEventService", () => ({ enqueueWorkflowEvent }));

import { recordIntegrationEvent, syncClaimStatus } from "../integrations/sync/claimSync";
import { canTransition } from "../workflows/workflowTransitions";

const INTEGRATION = {
  id: "int-1", adapterKey: "api", insurerContactId: "ins-1",
  configuration: {}, credentials: [{ credentialReference: "env:X" }],
};

function adapterReturning(result: any, capabilities: Record<string, boolean> = { claimStatus: true }) {
  return {
    insurerId: "ins-1", adapterKey: "api", integrationType: "api",
    capabilities: { eligibility: false, preAuthorization: false, claimSubmission: false, documentUpload: false, claimStatus: false, supplementaryDocuments: false, settlementDetails: false, ...capabilities },
    getClaimStatus: vi.fn(async () => result),
  };
}

function statusResult(rawStatus: string, extra: Record<string, unknown> = {}) {
  return { supported: true, rawStatus, status: rawStatus, ...extra };
}

describe("integration event recording", () => {
  beforeEach(() => vi.clearAllMocks());

  it("is idempotent on (integrationId, externalEventId)", async () => {
    tx.integrationEvent.findUnique.mockResolvedValue({ id: "ev-existing" });
    const res = await recordIntegrationEvent(tx as any, {
      integrationId: "int-1", claimId: "c1", eventType: "webhook",
      externalEventId: "evt-1", payload: { a: 1 },
    });
    expect(res.duplicate).toBe(true);
    expect(tx.integrationEvent.create).not.toHaveBeenCalled();
  });

  it("creates a new event when no duplicate exists", async () => {
    tx.integrationEvent.findUnique.mockResolvedValue(null);
    tx.integrationEvent.create.mockImplementation(async ({ data }: any) => ({ id: "ev-1", ...data }));
    const res = await recordIntegrationEvent(tx as any, {
      integrationId: "int-1", claimId: "c1", eventType: "status_sync",
      externalEventId: "evt-2", payload: { status: "approved" },
    });
    expect(res.duplicate).toBe(false);
    expect(tx.integrationEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ integrationId: "int-1", externalEventId: "evt-2", processingStatus: "received" }),
    }));
  });
});

describe("claim status synchronization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getIntegrationForClaim.mockResolvedValue({ ok: true, claim: { id: "c1" }, integration: INTEGRATION });
    prisma.externalClaimReference.findFirst.mockResolvedValue(null);
    tx.externalClaimReference.findUnique.mockResolvedValue(null);
    tx.externalClaimReference.upsert.mockResolvedValue({});
    tx.integrationEvent.findUnique.mockResolvedValue(null);
    tx.integrationEvent.create.mockImplementation(async ({ data }: any) => ({ id: "ev-1", ...data }));
    tx.integrationEvent.update.mockResolvedValue({});
  });

  it("refuses integrations that don't belong to the claim's insurer", async () => {
    getIntegrationForClaim.mockResolvedValue({ ok: false, reason: "integration does not belong to this claim's insurer" });
    const res = await syncClaimStatus({ claimId: "c1", integrationId: "int-OTHER" });
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/does not belong/);
    expect(createAdapter).not.toHaveBeenCalled();
  });

  it("returns explicit unsupported when the adapter lacks claimStatus", async () => {
    createAdapter.mockReturnValue(adapterReturning({}, {}));
    const res = await syncClaimStatus({ claimId: "c1", integrationId: "int-1" });
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/capability not supported/);
  });

  it("an integration approval emits insurer.decision with decision=approved", async () => {
    createAdapter.mockReturnValue(adapterReturning(statusResult("approved", { settlementAmount: "50000", currency: "INR" })));
    const res = await syncClaimStatus({ claimId: "c1", integrationId: "int-1" });
    expect(res.ok).toBe(true);
    expect(res.status).toBe("approved");
    const decisionCall = enqueueWorkflowEvent.mock.calls.find((c) => c[1].type === "insurer.decision");
    expect(decisionCall).toBeTruthy();
    expect(decisionCall![1].payload.decision).toBe("approved");
    expect(decisionCall![1].source).toBe("integration");
    expect(decisionCall![1].claimId).toBe("c1");
  });

  it("an integration rejection emits insurer.decision with decision=rejected", async () => {
    createAdapter.mockReturnValue(adapterReturning(statusResult("rejected")));
    const res = await syncClaimStatus({ claimId: "c1", integrationId: "int-1" });
    expect(res.ok).toBe(true);
    expect(res.status).toBe("rejected");
    const decisionCall = enqueueWorkflowEvent.mock.calls.find((c) => c[1].type === "insurer.decision");
    expect(decisionCall![1].payload.decision).toBe("rejected");
  });

  it("an integration-sourced approval can actually transition the claim status", async () => {
    // The workflow engine maps insurer.decision → claim status using only
    // trusted sources; "integration" must be allowed for insurer decisions.
    expect(canTransition("under_review", "approved", "integration").allowed).toBe(true);
    expect(canTransition("submitted", "approved", "integration").allowed).toBe(true);
    expect(canTransition("under_review", "rejected", "integration").allowed).toBe(true);
    expect(canTransition("under_review", "partially_approved", "integration").allowed).toBe(true);
  });

  it("an explicit paid status emits settlement.received with paymentConfirmed and NO insurer.decision", async () => {
    createAdapter.mockReturnValue(adapterReturning(statusResult("paid", { settlementAmount: "50000", currency: "INR" })));
    const res = await syncClaimStatus({ claimId: "c1", integrationId: "int-1" });
    expect(res.ok).toBe(true);
    expect(res.status).toBe("paid");
    const types = enqueueWorkflowEvent.mock.calls.map((c) => c[1].type);
    expect(types).toContain("settlement.received");
    expect(types).not.toContain("insurer.decision");
    const settlementCall = enqueueWorkflowEvent.mock.calls.find((c) => c[1].type === "settlement.received");
    expect(settlementCall![1].payload.paymentConfirmed).toBe(true);
  });

  it("approval alone never produces a paid claim status or confirmed settlement", async () => {
    createAdapter.mockReturnValue(adapterReturning(statusResult("approved", { settlementAmount: "50000", currency: "INR" })));
    await syncClaimStatus({ claimId: "c1", integrationId: "int-1" });
    const types = enqueueWorkflowEvent.mock.calls.map((c) => c[1].type);
    expect(types).not.toContain("settlement.received");
    // And approval does not map to "paid" anywhere in the payload.
    for (const call of enqueueWorkflowEvent.mock.calls) {
      expect(call[1].payload?.decision).not.toBe("paid");
    }
  });

  it("settled maps to unknown — no workflow events for ambiguous settlement status", async () => {
    createAdapter.mockReturnValue(adapterReturning(statusResult("settled")));
    const res = await syncClaimStatus({ claimId: "c1", integrationId: "int-1" });
    expect(res.ok).toBe(true);
    expect(res.status).toBe("unknown");
    expect(enqueueWorkflowEvent).not.toHaveBeenCalled();
  });

  it("repeated syncs of the same status do not re-emit workflow events", async () => {
    tx.externalClaimReference.findUnique.mockResolvedValue({ externalStatus: "approved" });
    createAdapter.mockReturnValue(adapterReturning(statusResult("approved", { settlementAmount: "50000", currency: "INR" })));
    const res = await syncClaimStatus({ claimId: "c1", integrationId: "int-1" });
    expect(res.ok).toBe(true);
    expect(enqueueWorkflowEvent).not.toHaveBeenCalled();
  });

  it("poll event ids are a stable hash of the normalized response", async () => {
    createAdapter.mockReturnValue(adapterReturning(statusResult("under_review")));
    const res = await syncClaimStatus({ claimId: "c1", integrationId: "int-1" });
    expect(res.ok).toBe(true);
    const created = tx.integrationEvent.create.mock.calls[0]?.[0]?.data?.externalEventId;
    expect(typeof created).toBe("string");
    expect(created).toMatch(/^poll-[a-f0-9]{64}$/);
    // The integration event is marked processed inside the same transaction.
    expect(tx.integrationEvent.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ processingStatus: "processed" }),
    }));
  });

  it("a workflow enqueue failure rolls back the whole sync transaction", async () => {
    createAdapter.mockReturnValue(adapterReturning(statusResult("approved")));
    enqueueWorkflowEvent.mockRejectedValueOnce(new Error("outbox unavailable"));
    const res = await syncClaimStatus({ claimId: "c1", integrationId: "int-1" });
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/outbox unavailable/);
    // The error path records a status_sync_error event for operators.
    expect(prisma.integrationEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ eventType: "status_sync_error" }),
    }));
  });
});
