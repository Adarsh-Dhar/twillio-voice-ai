import { describe, expect, it, vi, beforeEach } from "vitest";

const { prisma, tx } = vi.hoisted(() => {
  const tx = {
    claimEvidenceRequirement: {
      findFirst: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
    },
    claimEvent: { create: vi.fn() },
    workflowEventOutbox: { create: vi.fn(), findUnique: vi.fn() },
    claimParty: { findFirst: vi.fn() },
    contactFile: { findFirst: vi.fn() },
  };
  return {
    tx,
    prisma: {
      claimEvidenceRequirement: { findFirst: vi.fn() },
      claimParty: { findFirst: vi.fn() },
      contactFile: { findFirst: vi.fn() },
      // The global client deliberately has NO workflowEventOutbox — if the
      // route enqueues outside the transaction this throws, proving tx usage.
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    },
  };
});

vi.mock("@workspace/db-prisma", () => ({ prisma, Prisma: {} }));
vi.mock("../readiness/readinessEngine", () => ({
  scheduleReadinessReassessment: vi.fn(),
}));

import evidenceRouter from "../../routes/claimEvidence";

function mockRes() {
  const res: any = {
    locals: { claim: { id: "c1", policyId: null } },
    statusCode: 200,
    status(code: number) { this.statusCode = code; return this; },
    json: vi.fn(function (this: any, body: any) { this.body = body; return this; }),
    sendStatus: vi.fn(function (this: any, code: number) { this.statusCode = code; return this; }),
  };
  return res;
}

function mockReq(method: string, url: string, body: any = {}) {
  return { method, url, body, params: {}, query: {}, userId: "u1", headers: {} } as any;
}

function drive(req: any, res: any) {
  return new Promise<void>((resolve) => {
    (evidenceRouter as any).handle(req, res, () => resolve());
    // asyncHandler responds asynchronously; resolve on next tick after handlers
    setImmediate(() => setImmediate(() => resolve()));
  });
}

const requirement = {
  id: "e1", claimId: "c1", title: "Hospital bill", status: "uploaded",
  sourceFileId: "f1", source: "user_confirmed", reviewNotes: null,
  responsibleParty: null, sourceFile: { id: "f1", filename: "bill.pdf", mimeType: "application/pdf" },
};

describe("evidence workflow atomicity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.claimEvidenceRequirement.findFirst.mockResolvedValue(requirement);
    tx.claimEvidenceRequirement.findFirst.mockResolvedValue({ ...requirement, status: "uploaded" });
    tx.claimEvidenceRequirement.update.mockImplementation(async ({ data }: any) => ({ ...requirement, ...data }));
    tx.claimEvent.create.mockResolvedValue({ id: "audit-1" });
    tx.workflowEventOutbox.create.mockResolvedValue({ id: "out-1" });
    // counts: first call = outstanding (0), second = total (1)
    tx.claimEvidenceRequirement.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1);
  });

  it("verify commits requirement update, claim event and outbox event in one transaction", async () => {
    const res = mockRes();
    await drive(mockReq("POST", "/e1/verify", {}), res);
    expect(res.statusCode).toBe(200);
    expect(tx.claimEvidenceRequirement.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "verified" }),
    }));
    expect(tx.claimEvent.create).toHaveBeenCalled();
    expect(tx.workflowEventOutbox.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        claimId: "c1",
        eventType: "evidence.all_verified",
        idempotencyKey: "evidence.all_verified:c1:audit-1",
      }),
    });
  });

  it("an outbox failure fails the whole operation — nothing is silently committed", async () => {
    tx.workflowEventOutbox.create.mockRejectedValue(new Error("db down"));
    const res = mockRes();
    await drive(mockReq("POST", "/e1/verify", {}), res);
    expect(res.statusCode).toBe(500);
    // The update was attempted inside the tx; the error propagated rather
    // than being swallowed, so a real DB would roll it back.
    expect(tx.claimEvidenceRequirement.update).toHaveBeenCalled();
  });

  it("does not emit evidence.all_verified while requirements remain outstanding", async () => {
    tx.claimEvidenceRequirement.count.mockReset();
    tx.claimEvidenceRequirement.count.mockResolvedValueOnce(2); // outstanding > 0
    const res = mockRes();
    await drive(mockReq("POST", "/e1/verify", {}), res);
    expect(res.statusCode).toBe(200);
    expect(tx.workflowEventOutbox.create).not.toHaveBeenCalled();
  });

  it("approving an AI-proposed requirement never emits all_verified", async () => {
    prisma.claimEvidenceRequirement.findFirst.mockResolvedValue({ ...requirement, source: "ai_proposed" });
    const res = mockRes();
    await drive(mockReq("POST", "/e1/approve", {}), res);
    expect(res.statusCode).toBe(200);
    expect(tx.workflowEventOutbox.create).not.toHaveBeenCalled();
  });

  it("linking a document never emits all_verified", async () => {
    prisma.claimEvidenceRequirement.findFirst.mockResolvedValue({ ...requirement, status: "missing", sourceFileId: null });
    prisma.contactFile.findFirst.mockResolvedValue({ id: "f1", filename: "bill.pdf" });
    const res = mockRes();
    await drive(mockReq("POST", "/e1/link-document", { sourceFileId: "f1" }), res);
    expect(res.statusCode).toBe(200);
    expect(tx.workflowEventOutbox.create).not.toHaveBeenCalled();
  });
});
