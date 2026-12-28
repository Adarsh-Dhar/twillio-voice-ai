import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { state, txMock } = vi.hoisted(() => {
  const state = {
    share: null as any,
    queryRawResult: [{ id: "sh-1" }] as any[],
    fileCreated: false,
  };
  const txMock = {
    $queryRaw: async () => state.queryRawResult,
    documentRequest: {
      findFirst: async () => ({ id: "req-1", claimId: "claim-1", status: "shared", title: "Discharge summary", requirementId: null }),
      update: async () => ({}),
    },
    contactFile: {
      create: async () => {
        state.fileCreated = true;
        return { id: "file-1" };
      },
    },
    claimEvidenceRequirement: { updateMany: async () => ({ count: 0 }) },
  };
  return { state, txMock };
});

vi.mock("@workspace/db-prisma", () => ({
  prisma: {
    $transaction: async (cb: any) => cb(txMock),
    externalShare: { findUnique: async () => state.share },
    documentRequest: {
      findFirst: async () => ({ id: "req-1", claimId: "claim-1", status: "shared", title: "Discharge summary" }),
    },
    claim: {
      findUnique: async () => ({ id: "claim-1", contactId: "c-1", ownerId: "user-1" }),
    },
  },
}));

vi.mock("../../services/events/claimEvents", () => ({ recordClaimEvent: vi.fn(async () => ({})) }));
vi.mock("../../services/readiness/readinessEngine", () => ({
  scheduleReadinessReassessment: vi.fn(),
}));

describe("external share security", () => {
  let server: ReturnType<ReturnType<typeof express>["listen"]>;
  let base = "";

  const liveShare = () => ({
    id: "sh-1",
    claimId: "claim-1",
    resourceType: "document_request",
    resourceId: "req-1",
    permissions: "upload",
    purpose: "Upload: Discharge summary",
    expiresAt: new Date(Date.now() + 3600_000),
    revokedAt: null,
    usedAt: null,
    maxUses: 1,
    useCount: 0,
    createdAt: new Date(),
  });

  beforeAll(async () => {
    const { default: router } = await import("../../routes/externalShares");
    const app = express();
    app.use("/share", router);
    await new Promise<void>((done) => {
      server = app.listen(0, () => done());
    });
    base = `http://localhost:${(server.address() as { port: number }).port}/share`;
  });

  afterAll(() => server.close());

  function upload(token: string) {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], { type: "application/pdf" }), "bill.pdf");
    return fetch(`${base}/${token}/upload`, { method: "POST", body: form });
  }

  it("rejects an exhausted single-use share token", async () => {
    state.share = { ...liveShare(), useCount: 1 };
    const res = await fetch(`${base}/sh_token`);
    expect(res.status).toBe(404);
  });

  it("accepts a valid upload and stores the file transactionally", async () => {
    state.share = liveShare();
    state.queryRawResult = [{ id: "sh-1" }];
    state.fileCreated = false;
    const res = await upload("valid-token");
    expect(res.status).toBe(201);
    expect(state.fileCreated).toBe(true);
  });

  it("rejects a concurrent/second upload when the share is already claimed", async () => {
    state.share = liveShare();
    state.queryRawResult = []; // atomic claim lost the race
    state.fileCreated = false;
    const res = await upload("valid-token");
    expect(res.status).toBe(410);
    expect(state.fileCreated).toBe(false);
  });

  it("rejects upload when the document request is no longer open", async () => {
    state.share = liveShare();
    state.queryRawResult = [{ id: "sh-1" }];
    txMock.documentRequest.findFirst = async () => ({ id: "req-1", claimId: "claim-1", status: "fulfilled", title: "x", requirementId: null });
    const res = await upload("valid-token");
    expect(res.status).toBe(410);
    txMock.documentRequest.findFirst = async () => ({ id: "req-1", claimId: "claim-1", status: "shared", title: "Discharge summary", requirementId: null });
  });
});
