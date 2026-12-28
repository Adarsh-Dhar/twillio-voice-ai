import { describe, expect, it, vi, beforeEach } from "vitest";

const { prisma, getIntegrationForClaim, createAdapter, enqueueWorkflowEvent } = vi.hoisted(() => ({
  prisma: {
    integrationEvent: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    externalClaimReference: { findFirst: vi.fn(), upsert: vi.fn() },
  },
  getIntegrationForClaim: vi.fn(),
  createAdapter: vi.fn(),
  enqueueWorkflowEvent: vi.fn(async (_client: any, _input: any) => ({})),
}));

vi.mock("@workspace/db-prisma", () => ({ prisma, Prisma: {} }));
vi.mock("../integrations/sync/integrationForClaim", () => ({ getIntegrationForClaim }));
vi.mock("../integrations/integrationRegistry", () => ({ createAdapter }));
vi.mock("../events/claimEvents", () => ({ recordClaimEvent: vi.fn(async () => ({})) }));
vi.mock("../workflows/workflowEventService", () => ({ enqueueWorkflowEvent }));

import { recordIntegrationEvent, syncClaimStatus } from "../integrations/sync/claimSync";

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

describe("integration event recording", () => {
  beforeEach(() => vi.clearAllMocks());

  it("is idempotent on (integrationId, externalEventId)", async () => {
    prisma.integrationEvent.findUnique.mockResolvedValue({ id: "ev-existing" });
    const res = await recordIntegrationEvent({
      integrationId: "int-1", claimId: "c1", eventType: "webhook",
      externalEventId: "evt-1", payload: { a: 1 },
    });
    expect(res.duplicate).toBe(true);
    expect(prisma.integrationEvent.create).not.toHaveBeenCalled();
  });

  it("creates a new event when no duplicate exists", async () => {
    prisma.integrationEvent.findUnique.mockResolvedValue(null);
    prisma.integrationEvent.create.mockImplementation(async ({ data }: any) => ({ id: "ev-1", ...data }));
    const res = await recordIntegrationEvent({
      integrationId: "int-1", claimId: "c1", eventType: "status_sync",
      externalEventId: "evt-2", payload: { status: "approved" },
    });
    expect(res.duplicate).toBe(false);
    expect(prisma.integrationEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ integrationId: "int-1", externalEventId: "evt-2", processingStatus: "received" }),
    }));
  });
});

describe("claim status synchronization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getIntegrationForClaim.mockResolvedValue({ ok: true, claim: { id: "c1" }, integration: INTEGRATION });
    prisma.externalClaimReference.findFirst.mockResolvedValue(null);
    prisma.externalClaimReference.upsert.mockResolvedValue({});
    prisma.integrationEvent.findUnique.mockResolvedValue(null);
    prisma.integrationEvent.create.mockImplementation(async ({ data }: any) => ({ id: "ev-1", ...data }));
    prisma.integrationEvent.update.mockResolvedValue({});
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

  it("a verified insurer decision emits insurer.decision + settlement.received workflow events", async () => {
    createAdapter.mockReturnValue(adapterReturning({
      supported: true, rawStatus: "approved", status: "approved",
      settlementAmount: "50000", currency: "INR",
    }));
    const res = await syncClaimStatus({ claimId: "c1", integrationId: "int-1" });
    expect(res.ok).toBe(true);
    expect(res.status).toBe("approved");
    const types = enqueueWorkflowEvent.mock.calls.map((c) => c[1].type);
    expect(types).toContain("insurer.decision");
    expect(types).toContain("settlement.received");
    for (const call of enqueueWorkflowEvent.mock.calls) {
      expect(call[1].source).toBe("integration");
      expect(call[1].claimId).toBe("c1");
    }
  });

  it("repeated syncs of the same status do not re-emit workflow events", async () => {
    prisma.externalClaimReference.findFirst.mockResolvedValue({ externalStatus: "approved" });
    createAdapter.mockReturnValue(adapterReturning({
      supported: true, rawStatus: "approved", status: "approved",
      settlementAmount: "50000", currency: "INR",
    }));
    const res = await syncClaimStatus({ claimId: "c1", integrationId: "int-1" });
    expect(res.ok).toBe(true);
    expect(enqueueWorkflowEvent).not.toHaveBeenCalled();
  });
});
