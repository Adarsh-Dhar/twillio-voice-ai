import { describe, expect, it, vi, beforeEach } from "vitest";

const { prisma, tx, stubRouter } = vi.hoisted(() => {
  const stubRouter = ((_req: any, _res: any, next: any) => next()) as any;
  const tx = {
    claim: { update: vi.fn(), findUnique: vi.fn() },
    claimEvent: { update: vi.fn(), create: vi.fn() },
    claimAction: { create: vi.fn(), upsert: vi.fn() },
    call: { findUnique: vi.fn() },
    claimEvidenceRequirement: { findFirst: vi.fn() },
    extractedFact: { findMany: vi.fn() },
    workflowEventOutbox: { create: vi.fn(), findUnique: vi.fn() },
  };
  return {
    tx,
    stubRouter,
    prisma: {
      claim: { findFirst: vi.fn(), findUnique: vi.fn() },
      claimEvent: { findFirst: vi.fn() },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
      // No workflowEventOutbox on the global client — proves tx usage.
    },
  };
});

vi.mock("@workspace/db-prisma", () => ({
  prisma,
  Prisma: { PrismaClientKnownRequestError: class extends Error { code = ""; } },
}));

// Stub every sub-router and heavy service the claims router mounts/imports.
// A bare middleware function is a valid Express router for mounting.
vi.mock("../../routes/claimActions", () => ({ default: stubRouter }));
vi.mock("../../routes/claimParties", () => ({ default: stubRouter }));
vi.mock("../../routes/claimDisputes", () => ({ default: stubRouter }));
vi.mock("../../routes/claimCopilot", () => ({ default: stubRouter }));
vi.mock("../../routes/claimEvidence", () => ({ default: stubRouter }));
vi.mock("../../routes/readiness", () => ({ default: stubRouter }));
vi.mock("../../routes/claimCoordination", () => ({ default: stubRouter }));
vi.mock("../../routes/claimIntegrations", () => ({ default: stubRouter }));
vi.mock("../../routes/claimValuation", () => ({ default: stubRouter }));
vi.mock("../../routes/claimWorkflow", () => ({ default: stubRouter }));
vi.mock("../../services/twilioCall", () => ({
  dialContact: vi.fn(), normalizePhone: vi.fn((p: string) => p),
}));
vi.mock("../../services/callStatus", () => ({ recordCallStatus: vi.fn() }));
vi.mock("../../services/contactFiles", () => ({
  checkUpload: vi.fn(), MAX_FILE_BYTES: 1, MAX_FILES_PER_CONTACT: 1,
}));
vi.mock("../../services/documents/documentAnalyzer", () => ({ processDocumentFile: vi.fn() }));
vi.mock("../../services/documents/factExtractor", () => ({ persistExtractedFacts: vi.fn() }));
vi.mock("../../services/documents/policyClauseExtractor", () => ({ persistPolicyClauses: vi.fn() }));
vi.mock("../../services/documents/evidenceGenerator", () => ({ generateEvidenceRequirements: vi.fn() }));
vi.mock("../../services/parties/partyResolution", () => ({ resolveCallTarget: vi.fn() }));
vi.mock("../../services/actions/actionExtractor", () => ({ extractProposedActions: vi.fn(() => []) }));
vi.mock("../../services/actions/actionService", () => ({ proposeClaimAction: vi.fn() }));
vi.mock("../../services/readiness/readinessEngine", () => ({ scheduleReadinessReassessment: vi.fn() }));
vi.mock("@google/genai", () => ({ GoogleGenAI: class {} }));

import claimsRouter from "../../routes/claims";

function mockRes() {
  const res: any = {
    locals: {},
    statusCode: 200,
    status(code: number) { this.statusCode = code; return this; },
    json: vi.fn(function (this: any, body: any) { this.body = body; return this; }),
    sendStatus: vi.fn(function (this: any, code: number) { this.statusCode = code; return this; }),
    setHeader: vi.fn(), set: vi.fn(), end: vi.fn(),
  };
  return res;
}

const claim = {
  id: "c1", ownerId: "u1", contactId: "ct1", claimType: "cashless",
  status: "submitted", policyId: null, archivedAt: null,
  claimNumber: "CLM-1", policyNumber: null, policyholder: null,
  claimAmount: null, settlementAmount: null, nextAction: null,
  nextActionDate: null, explanation: null, representative: null,
  reference: null, missingDocuments: null, analysis: null,
};

const callEvent = (data: any, callId: string | null = "call-1") => ({
  id: "ev1", claimId: "c1", callId, type: "update", summary: "Call update",
  data, createdAt: new Date(),
});

function insurerCall(partyRole: string) {
  return {
    id: "call-1", claimId: "c1", claimPartyId: "p1",
    claimParty: { role: partyRole },
  };
}

async function confirm(body: any, eventData: any, partyRole = "insurer", claimType = "cashless") {
  prisma.claim.findFirst.mockResolvedValue({ ...claim, claimType });
  prisma.claimEvent.findFirst.mockResolvedValue(callEvent(eventData));
  tx.call.findUnique.mockResolvedValue(insurerCall(partyRole));
  tx.claim.update.mockResolvedValue({});
  tx.claimEvent.update.mockResolvedValue({});
  tx.workflowEventOutbox.create.mockResolvedValue({ id: "o1" });

  const req = { method: "POST", url: "/c1/events/ev1/confirm", body, params: {}, query: {}, userId: "u1", headers: {} } as any;
  const res = mockRes();
  await new Promise<void>((resolve) => {
    (claimsRouter as any).handle(req, res, () => resolve());
    setImmediate(() => setImmediate(() => resolve()));
  });
  return res;
}

const emittedTypes = () =>
  tx.workflowEventOutbox.create.mock.calls.map((c) => c[0].data.eventType);

describe("call confirmation → workflow events", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx.claimEvidenceRequirement.findFirst.mockResolvedValue(null);
    tx.extractedFact.findMany.mockResolvedValue([]);
  });

  it("confirmed insurer approval enqueues insurer.decision with a deterministic key", async () => {
    const res = await confirm({ status: "approved" }, { status: "approved", source: "phone" });
    expect(res.statusCode).toBe(204);
    expect(emittedTypes()).toContain("insurer.decision");
    const call = tx.workflowEventOutbox.create.mock.calls.find((c) => c[0].data.eventType === "insurer.decision");
    expect(call![0].data).toMatchObject({
      claimId: "c1",
      source: "user",
      idempotencyKey: "call-confirmation:ev1:insurer.decision",
      payload: expect.objectContaining({ decision: "approved", via: "call_confirmation" }),
    });
  });

  it("confirmed under_review on an insurer call enqueues insurer.acknowledged", async () => {
    await confirm({ status: "under_review" }, { status: "under_review" });
    expect(emittedTypes()).toContain("insurer.acknowledged");
  });

  it("a settlement amount enqueues settlement.received without claiming payment", async () => {
    await confirm({ settlementAmount: "42000" }, { settlementAmount: "42000" });
    const call = tx.workflowEventOutbox.create.mock.calls.find((c) => c[0].data.eventType === "settlement.received");
    expect(call).toBeTruthy();
    expect(call![0].data.payload.paymentConfirmed).toBe(false);
  });

  it("status paid marks the settlement as confirmed payment", async () => {
    await confirm({ status: "paid", settlementAmount: "42000" }, {});
    const call = tx.workflowEventOutbox.create.mock.calls.find((c) => c[0].data.eventType === "settlement.received");
    expect(call![0].data.payload.paymentConfirmed).toBe(true);
  });

  it("AI proposals alone never emit events — only explicit confirmation does", async () => {
    // No milestone flags in the body → nothing emitted even though the
    // proposal exists on the event.
    const res = await confirm({}, {
      cashlessMilestones: {
        preAuthorization: { status: "approved", reference: "PA-1", sourceQuote: "approved" },
        treatmentCompleted: { value: true, sourceQuote: "discharged" },
      },
    });
    expect(res.statusCode).toBe(204);
    expect(tx.workflowEventOutbox.create).not.toHaveBeenCalled();
  });

  it("confirmed pre-authorization on a cashless insurer call emits preauth.received", async () => {
    await confirm({ confirmPreAuthorization: true }, {
      cashlessMilestones: {
        preAuthorization: { status: "approved", reference: "PA-1", sourceQuote: "approved" },
      },
    });
    expect(emittedTypes()).toContain("preauth.received");
  });

  it("preauth.received is refused for reimbursement claims", async () => {
    await confirm({ confirmPreAuthorization: true }, {
      cashlessMilestones: {
        preAuthorization: { status: "approved", reference: "PA-1", sourceQuote: "approved" },
      },
    }, "insurer", "reimbursement");
    expect(emittedTypes()).not.toContain("preauth.received");
  });

  it("preauth.received requires the proposal to exist on the call event", async () => {
    await confirm({ confirmPreAuthorization: true }, {});
    expect(emittedTypes()).not.toContain("preauth.received");
  });

  it("treatment.completed requires a hospital/doctor call or verified discharge evidence", async () => {
    const eventData = {
      cashlessMilestones: { treatmentCompleted: { value: true, sourceQuote: "discharged" } },
    };
    // Insurer call + no verified evidence → no event.
    await confirm({ confirmTreatmentCompleted: true }, eventData, "insurer");
    expect(emittedTypes()).not.toContain("treatment.completed");
    // Hospital call → event emitted.
    await confirm({ confirmTreatmentCompleted: true }, eventData, "hospital");
    expect(emittedTypes()).toContain("treatment.completed");
    // Insurer call + verified discharge evidence → event emitted.
    tx.claimEvidenceRequirement.findFirst.mockResolvedValue({ id: "req-1" });
    await confirm({ confirmTreatmentCompleted: true }, eventData, "insurer");
    expect(emittedTypes()).toContain("treatment.completed");
  });

  it("treatment.completed is NOT emitted for weakly-linked discharge evidence", async () => {
    const eventData = {
      cashlessMilestones: { treatmentCompleted: { value: true, sourceQuote: "discharged" } },
    };
    // Verified requirement whose source file is missing/incomplete → the
    // query returns nothing (Prisma filters on processingStatus) → no event.
    tx.claimEvidenceRequirement.findFirst.mockResolvedValue(null);
    tx.extractedFact.findMany.mockResolvedValue([]);
    await confirm({ confirmTreatmentCompleted: true }, eventData, "insurer");
    expect(emittedTypes()).not.toContain("treatment.completed");

    // Verified facts without a usable source page/quotation don't count.
    tx.extractedFact.findMany.mockResolvedValue([
      { sourcePage: null, sourceQuote: "discharged" },
      { sourcePage: 1, sourceQuote: "   " },
    ]);
    await confirm({ confirmTreatmentCompleted: true }, eventData, "insurer");
    expect(emittedTypes()).not.toContain("treatment.completed");

    // A fact with a real page + quotation on a completed file does count.
    tx.extractedFact.findMany.mockResolvedValue([
      { sourcePage: 2, sourceQuote: "Discharged in stable condition" },
    ]);
    await confirm({ confirmTreatmentCompleted: true }, eventData, "insurer");
    expect(emittedTypes()).toContain("treatment.completed");
  });

  it("events from a non-insurer call cannot produce insurer events", async () => {
    await confirm({ status: "approved" }, { status: "approved" }, "hospital");
    expect(emittedTypes()).not.toContain("insurer.decision");
    expect(emittedTypes()).not.toContain("insurer.acknowledged");
  });

  it("an arbitrary eventType/source in the request body is ignored", async () => {
    await confirm({ status: "approved", eventType: "claim.closed", source: "integration" }, { status: "approved" });
    const types = emittedTypes();
    expect(types).toEqual(["insurer.decision"]);
    for (const c of tx.workflowEventOutbox.create.mock.calls) {
      expect(c[0].data.source).toBe("user");
    }
  });

  it.each(["pending", "rejected"])("a %s pre-authorization is recorded but never advances the workflow", async (status) => {
    const res = await confirm({ confirmPreAuthorization: true }, {
      cashlessMilestones: {
        preAuthorization: { status, reference: "PA-9", sourceQuote: status },
      },
    });
    expect(res.statusCode).toBe(204);
    expect(emittedTypes()).not.toContain("preauth.received");
    // The confirmed result stays on the timeline…
    expect(tx.claimEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        claimId: "c1",
        summary: `Pre-authorization ${status}`,
      }),
    }));
    // …and a follow-up action is created for pending/rejected outcomes.
    expect(tx.claimAction.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ claimId: "c1", status: "active" }),
    }));
  });
});
