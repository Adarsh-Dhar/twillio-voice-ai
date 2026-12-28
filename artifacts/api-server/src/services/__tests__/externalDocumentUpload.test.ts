import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.TEST_MODE = "true"; // disables rate limiters for this suite

const { prisma, fulfillDocumentRequest } = vi.hoisted(() => ({
  prisma: {
    externalShare: { findUnique: vi.fn() },
    documentRequest: { findUnique: vi.fn(), findFirst: vi.fn() },
    claim: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
  fulfillDocumentRequest: vi.fn(async () => ({})),
}));

vi.mock("@workspace/db-prisma", () => ({ prisma, Prisma: {} }));
vi.mock("../coordination/documentRequests", () => ({ fulfillDocumentRequest }));
vi.mock("../readiness/readinessEngine", () => ({ scheduleReadinessReassessment: vi.fn() }));
vi.mock("../events/claimEvents", () => ({ recordClaimEvent: vi.fn(async () => ({})) }));

const LIVE_SHARE = {
  id: "share-1", claimId: "c1", resourceType: "document_request", resourceId: "dr-1",
  permissions: "upload", purpose: "Discharge summary", expiresAt: new Date(Date.now() + 3600_000),
  revokedAt: null, usedAt: null, maxUses: 1, useCount: 0,
};

const OPEN_REQUEST = { id: "dr-1", claimId: "c1", title: "Discharge summary", description: "Please upload", status: "pending", documentType: "discharge_summary" };

describe("public external document upload", () => {
  let server: ReturnType<ReturnType<typeof express>["listen"]>;
  let base = "";

  beforeAll(async () => {
    const { default: router } = await import("../../routes/externalShares");
    const app = express();
    app.use("/share", router);
    await new Promise<void>((done) => { server = app.listen(0, () => done()); });
    base = `http://localhost:${(server.address() as { port: number }).port}`;
  });

  afterAll(() => server.close());

  beforeEach(() => {
    // clearAllMocks keeps the module-mock implementations (async fns) intact.
    vi.clearAllMocks();
  });

  it("returns only the requested resource's public view", async () => {
    prisma.externalShare.findUnique.mockResolvedValue(LIVE_SHARE);
    prisma.documentRequest.findUnique.mockResolvedValue(OPEN_REQUEST);
    const res = await fetch(`${base}/share/sh_validtoken`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.resourceType).toBe("document_request");
    expect(body.title).toBe("Discharge summary");
    // Never leaks claim internals.
    expect(body.claimId).toBeUndefined();
    expect(body.ownerId).toBeUndefined();
  });

  it("rejects unknown/expired/revoked tokens with 404", async () => {
    prisma.externalShare.findUnique.mockResolvedValue(null);
    const res = await fetch(`${base}/share/sh_dead`);
    expect(res.status).toBe(404);
  });

  it("view-only shares cannot upload", async () => {
    prisma.externalShare.findUnique.mockResolvedValue({ ...LIVE_SHARE, permissions: "view" });
    const form = new FormData();
    form.append("file", new Blob(["%PDF-1.4 fake"], { type: "application/pdf" }), "doc.pdf");
    const res = await fetch(`${base}/share/sh_validtoken/upload`, { method: "POST", body: form });
    expect(res.status).toBe(403);
  });

  it("a valid upload is stored on the claim and fulfils the request atomically", async () => {
    prisma.externalShare.findUnique.mockResolvedValue(LIVE_SHARE);
    prisma.documentRequest.findFirst.mockResolvedValue(OPEN_REQUEST);
    prisma.documentRequest.findUnique.mockResolvedValue(OPEN_REQUEST);
    prisma.claim.findUnique.mockResolvedValue({ id: "c1", contactId: "ct-1", ownerId: "owner-1" });

    const contactFileCreate = vi.fn(async ({ data }: any) => ({ id: "file-1", ...data }));
    const txDocumentRequestFindFirst = vi.fn(async () => OPEN_REQUEST);
    prisma.$transaction.mockImplementation(async (fn: any) => fn({
      $queryRaw: vi.fn(async () => [{ id: "share-1" }]), // claimShareUse wins
      documentRequest: { findFirst: txDocumentRequestFindFirst },
      contactFile: { create: contactFileCreate },
    }));

    const form = new FormData();
    form.append("file", new Blob(["%PDF-1.4 fake content"], { type: "application/pdf" }), "discharge.pdf");
    const res = await fetch(`${base}/share/sh_validtoken/upload`, { method: "POST", body: form });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.ok).toBe(true);

    // File stored under the policyholder's account — external party gets no account.
    expect(contactFileCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ ownerId: "owner-1", claimId: "c1", processingStatus: "uploaded" }),
    }));
    expect(fulfillDocumentRequest).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "dr-1", claimId: "c1", fileId: "file-1" }),
      expect.anything(),
    );
  });

  it("an exhausted single-use share cannot upload again", async () => {
    prisma.externalShare.findUnique.mockResolvedValue({ ...LIVE_SHARE, useCount: 1 });
    const form = new FormData();
    form.append("file", new Blob(["x"], { type: "application/pdf" }), "doc.pdf");
    const res = await fetch(`${base}/share/sh_validtoken/upload`, { method: "POST", body: form });
    expect(res.status).toBe(404);
  });

  it("rejects disallowed file types", async () => {
    prisma.externalShare.findUnique.mockResolvedValue(LIVE_SHARE);
    prisma.documentRequest.findFirst.mockResolvedValue(OPEN_REQUEST);
    prisma.documentRequest.findUnique.mockResolvedValue(OPEN_REQUEST);
    prisma.claim.findUnique.mockResolvedValue({ id: "c1", contactId: "ct-1", ownerId: "owner-1" });
    prisma.$transaction.mockImplementation(async (fn: any) => fn({
      $queryRaw: vi.fn(async () => [{ id: "share-1" }]),
      documentRequest: { findFirst: vi.fn(async () => OPEN_REQUEST) },
      contactFile: { create: vi.fn(async ({ data }: any) => ({ id: "f", ...data })) },
    }));
    const form = new FormData();
    form.append("file", new Blob(["MZ"], { type: "application/x-msdownload" }), "evil.exe");
    const res = await fetch(`${base}/share/sh_validtoken/upload`, { method: "POST", body: form });
    expect(res.status).toBe(415);
  });
});
