import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { prisma } from "@workspace/db-prisma";

// Gemini is faked — the analyzer returns a canned extraction per test.
vi.mock("../disputes/rejectionAnalyzer", () => ({
  analyzeRejection: vi.fn(),
}));

import { analyzeRejection, type RejectionAnalysisResult } from "../disputes/rejectionAnalyzer";
import app from "../../app";
import { signToken } from "../../lib/jwt";

const analyzeMock = vi.mocked(analyzeRejection);

const runId = `t-deadline-${Date.now()}`;
const created = { accounts: [] as string[], claims: [] as string[], files: [] as string[] };
let seq = 0;

let server: Server;
let baseUrl: string;

function mockAnalysis(over: Partial<RejectionAnalysisResult> = {}) {
  analyzeMock.mockResolvedValue({
    reason: "Claim denied by insurer",
    supportingEvidence: [],
    missingEvidence: [],
    questionsForInsurer: [],
    possibleResponse: [],
    appealDeadline: null,
    appealDeadlineQuote: null,
    settlementItems: [],
    ...over,
  });
}

async function fixture() {
  const id = `${runId}-${++seq}`;
  const o = await prisma.account.create({ data: { email: `${id}-o@example.com`, name: "Owner" } });
  const insurer = await prisma.account.create({
    data: { email: `${id}-i@example.com`, name: "Insurer", isService: true, ownerId: o.id },
  });
  const claim = await prisma.claim.create({ data: { ownerId: o.id, contactId: insurer.id, claimNumber: `CLM-${id}` } });
  created.accounts.push(o.id, insurer.id);
  created.claims.push(claim.id);
  return { owner: o, insurer, claim };
}

async function sourceFile(f: { owner: { id: string }; insurer: { id: string }; claim: { id: string } }, pages: { pageNumber: number; text: string }[]) {
  const file = await prisma.contactFile.create({
    data: {
      ownerId: f.owner.id,
      contactId: f.insurer.id,
      claimId: f.claim.id,
      filename: `rejection-${runId}-${seq}.pdf`,
      mimeType: "application/pdf",
      size: 1024,
      data: Buffer.from("fake-pdf"),
      documentType: "rejection_letter",
      pages: { create: pages.map((p) => ({ pageNumber: p.pageNumber, textContent: p.text, extractionMethod: "test" })) },
    },
  });
  created.files.push(file.id);
  return file;
}

async function makeDispute(claimId: string, sourceDocumentId: string | null) {
  return prisma.claimDispute.create({
    data: { claimId, type: "rejection", insurerReason: "Claim denied", sourceDocumentId },
  });
}

beforeAll(async () => {
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await prisma.claimAction.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimEvent.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimDispute.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.contactFile.deleteMany({ where: { id: { in: created.files } } });
  await prisma.claim.deleteMany({ where: { id: { in: created.claims } } });
  await prisma.account.deleteMany({ where: { id: { in: created.accounts } } });
});

describe("source-verified appeal deadlines", () => {
  it("populates deadlineAt only when the quote is verbatim on a source page, recording the page", async () => {
    const f = await fixture();
    const localToken = signToken({ userId: f.owner.id, email: f.owner.email ?? "" });
    const localApi = (path: string, init?: RequestInit) =>
      fetch(`${baseUrl}/api${path}`, {
        ...init,
        headers: { "content-type": "application/json", authorization: `Bearer ${localToken}` },
      });

    const file = await sourceFile(f, [
      { pageNumber: 1, text: "Your claim for Rs 50,000 has been reviewed. The following reasons apply." },
      { pageNumber: 2, text: "Policy exclusion 4.2 applies. You must submit your appeal by 15 March 2027. Failure to do so will close the claim." },
    ]);
    const dispute = await makeDispute(f.claim.id, file.id);

    mockAnalysis({
      appealDeadline: "2027-03-15",
      appealDeadlineQuote: "You must submit your appeal by 15 March 2027",
    });

    const res = await localApi(`/claims/${f.claim.id}/disputes/${dispute.id}/analyze`, { method: "POST" });
    expect(res.status).toBe(200);

    const updated = await prisma.claimDispute.findUnique({ where: { id: dispute.id } });
    expect(updated?.deadlineVerificationStatus).toBe("source_verified");
    expect(updated?.deadlineSourcePage).toBe(2);
    expect(updated?.deadlineSourceQuote).toContain("15 March 2027");
    expect(updated?.deadlineAt?.toISOString().slice(0, 10)).toBe("2027-03-15");

    // Verified deadline creates an ACTIVE reminder action.
    const action = await prisma.claimAction.findFirst({
      where: { claimId: f.claim.id, dedupeKey: `appeal-deadline:${dispute.id}` },
    });
    expect(action?.status).toBe("active");
    expect(action?.requiresApproval).toBe(false);
    expect(action?.nextReminderAt).not.toBeNull();
  });

  it("keeps a plausible but unverified future date as a suggestion, never deadlineAt or an active reminder", async () => {
    const f = await fixture();
    const localToken = signToken({ userId: f.owner.id, email: f.owner.email ?? "" });
    const localApi = (path: string, init?: RequestInit) =>
      fetch(`${baseUrl}/api${path}`, {
        ...init,
        headers: { "content-type": "application/json", authorization: `Bearer ${localToken}` },
      });

    const file = await sourceFile(f, [
      { pageNumber: 1, text: "Claim denied. No appeal deadline is stated anywhere in this letter." },
    ]);
    const dispute = await makeDispute(f.claim.id, file.id);

    // The model hallucinates a plausible date + quote that is NOT in the document.
    mockAnalysis({
      appealDeadline: "2027-04-01",
      appealDeadlineQuote: "You must appeal within 30 days of this letter",
    });

    const res = await localApi(`/claims/${f.claim.id}/disputes/${dispute.id}/analyze`, { method: "POST" });
    expect(res.status).toBe(200);

    const updated = await prisma.claimDispute.findUnique({ where: { id: dispute.id } });
    expect(updated?.deadlineAt).toBeNull();
    expect(updated?.deadlineVerificationStatus).toBe("unverified");
    const extraction = (updated?.analysis as { deadlineExtraction?: { suggestedDeadlineAt?: string; verified?: boolean } })
      ?.deadlineExtraction;
    expect(extraction?.suggestedDeadlineAt?.slice(0, 10)).toBe("2027-04-01");
    expect(extraction?.verified).toBe(false);

    // Only a PROPOSED review action — no active reminder.
    const suggested = await prisma.claimAction.findFirst({
      where: { claimId: f.claim.id, dedupeKey: `appeal-deadline-suggest:${dispute.id}` },
    });
    expect(suggested?.status).toBe("proposed");
    expect(suggested?.requiresApproval).toBe(true);
    expect(suggested?.nextReminderAt).toBeNull();
    expect(await prisma.claimAction.findFirst({ where: { claimId: f.claim.id, dedupeKey: `appeal-deadline:${dispute.id}` } })).toBeNull();
  });

  it("rejects a real on-page quote that does not state the extracted date", async () => {
    const f = await fixture();
    const localToken = signToken({ userId: f.owner.id, email: f.owner.email ?? "" });
    const localApi = (path: string, init?: RequestInit) =>
      fetch(`${baseUrl}/api${path}`, {
        ...init,
        headers: { "content-type": "application/json", authorization: `Bearer ${localToken}` },
      });

    const file = await sourceFile(f, [
      { pageNumber: 1, text: "Your claim has been denied. You may contact our grievances team for further review of this decision." },
    ]);
    const dispute = await makeDispute(f.claim.id, file.id);

    // The quote is verbatim on the page, but the extracted date is invented —
    // the quote never states it, so it must NOT verify.
    mockAnalysis({
      appealDeadline: "2027-08-15",
      appealDeadlineQuote: "You may contact our grievances team for further review of this decision",
    });

    const res = await localApi(`/claims/${f.claim.id}/disputes/${dispute.id}/analyze`, { method: "POST" });
    expect(res.status).toBe(200);

    const updated = await prisma.claimDispute.findUnique({ where: { id: dispute.id } });
    expect(updated?.deadlineAt).toBeNull();
    expect(updated?.deadlineVerificationStatus).toBe("unverified");
    const extraction = (updated?.analysis as { deadlineExtraction?: { verified?: boolean; reason?: string } })
      ?.deadlineExtraction;
    expect(extraction?.verified).toBe(false);
    expect(extraction?.reason).toMatch(/does not state the extracted date/);
  });

  it("cannot verify a quote that only appears in a different document", async () => {
    const f = await fixture();
    const localToken = signToken({ userId: f.owner.id, email: f.owner.email ?? "" });
    const localApi = (path: string, init?: RequestInit) =>
      fetch(`${baseUrl}/api${path}`, {
        ...init,
        headers: { "content-type": "application/json", authorization: `Bearer ${localToken}` },
      });

    const selected = await sourceFile(f, [
      { pageNumber: 1, text: "Rejection letter for claim CLM-X. Reason: policy exclusion." },
    ]);
    // A second document DOES contain the deadline quote — but it is not the
    // dispute's selected source document.
    await sourceFile(f, [
      { pageNumber: 1, text: "Unrelated document. Appeal must be filed by 20 May 2027." },
    ]);
    const dispute = await makeDispute(f.claim.id, selected.id);

    mockAnalysis({
      appealDeadline: "2027-05-20",
      appealDeadlineQuote: "Appeal must be filed by 20 May 2027",
    });

    const res = await localApi(`/claims/${f.claim.id}/disputes/${dispute.id}/analyze`, { method: "POST" });
    expect(res.status).toBe(200);

    const updated = await prisma.claimDispute.findUnique({ where: { id: dispute.id } });
    expect(updated?.deadlineAt).toBeNull();
    expect(updated?.deadlineVerificationStatus).toBe("unverified");
    expect(updated?.deadlineSourcePage).toBeNull();
  });

  it("requires manual review when no source document was selected", async () => {
    const f = await fixture();
    const localToken = signToken({ userId: f.owner.id, email: f.owner.email ?? "" });
    const localApi = (path: string, init?: RequestInit) =>
      fetch(`${baseUrl}/api${path}`, {
        ...init,
        headers: { "content-type": "application/json", authorization: `Bearer ${localToken}` },
      });

    const dispute = await makeDispute(f.claim.id, null);
    mockAnalysis({
      appealDeadline: "2027-06-30",
      appealDeadlineQuote: "Appeal deadline 30 June 2027",
    });

    const res = await localApi(`/claims/${f.claim.id}/disputes/${dispute.id}/analyze`, { method: "POST" });
    expect(res.status).toBe(200);

    const updated = await prisma.claimDispute.findUnique({ where: { id: dispute.id } });
    expect(updated?.deadlineAt).toBeNull();
    expect(updated?.deadlineVerificationStatus).toBe("unverified");
  });

  it("lets the owner confirm a suggestion, recording user_confirmed", async () => {
    const f = await fixture();
    const localToken = signToken({ userId: f.owner.id, email: f.owner.email ?? "" });
    const localApi = (path: string, init?: RequestInit) =>
      fetch(`${baseUrl}/api${path}`, {
        ...init,
        headers: { "content-type": "application/json", authorization: `Bearer ${localToken}` },
      });

    const file = await sourceFile(f, [
      { pageNumber: 1, text: "Claim denied. Settlement offered at Rs 20,000." },
    ]);
    const dispute = await makeDispute(f.claim.id, file.id);
    mockAnalysis({ appealDeadline: "2027-07-15", appealDeadlineQuote: "appeal by 15 July 2027" });

    await localApi(`/claims/${f.claim.id}/disputes/${dispute.id}/analyze`, { method: "POST" });
    const before = await prisma.claimDispute.findUnique({ where: { id: dispute.id } });
    expect(before?.deadlineAt).toBeNull();
    const suggested = ((before?.analysis as { deadlineExtraction?: { suggestedDeadlineAt?: string } })
      ?.deadlineExtraction?.suggestedDeadlineAt) ?? "";
    expect(suggested).toContain("2027-07-15");

    const confirm = await localApi(`/claims/${f.claim.id}/disputes/${dispute.id}/deadline/confirm`, {
      method: "POST",
      body: JSON.stringify({ deadlineAt: suggested }),
    });
    expect(confirm.status).toBe(200);

    const after = await prisma.claimDispute.findUnique({ where: { id: dispute.id } });
    expect(after?.deadlineVerificationStatus).toBe("user_confirmed");
    expect(after?.deadlineConfirmedBy).toBe(f.owner.id);
    expect(after?.deadlineConfirmedAt).not.toBeNull();
    expect(after?.deadlineAt?.toISOString().slice(0, 10)).toBe("2027-07-15");

    // Confirmation creates the active reminder action.
    const action = await prisma.claimAction.findFirst({
      where: { claimId: f.claim.id, dedupeKey: `appeal-deadline:${dispute.id}` },
    });
    expect(action?.status).toBe("active");
    expect(action?.nextReminderAt).not.toBeNull();
  });

  it("retains a past deadline when it is source-verified", async () => {
    const f = await fixture();
    const localToken = signToken({ userId: f.owner.id, email: f.owner.email ?? "" });
    const localApi = (path: string, init?: RequestInit) =>
      fetch(`${baseUrl}/api${path}`, {
        ...init,
        headers: { "content-type": "application/json", authorization: `Bearer ${localToken}` },
      });

    const file = await sourceFile(f, [
      { pageNumber: 1, text: "Final notice: your appeal had to be received by 1 June 2026." },
    ]);
    const dispute = await makeDispute(f.claim.id, file.id);
    mockAnalysis({
      appealDeadline: "2026-06-01",
      appealDeadlineQuote: "appeal had to be received by 1 June 2026",
    });

    const res = await localApi(`/claims/${f.claim.id}/disputes/${dispute.id}/analyze`, { method: "POST" });
    expect(res.status).toBe(200);

    const updated = await prisma.claimDispute.findUnique({ where: { id: dispute.id } });
    expect(updated?.deadlineVerificationStatus).toBe("source_verified");
    expect(updated?.deadlineAt?.toISOString().slice(0, 10)).toBe("2026-06-01");
  });
});
