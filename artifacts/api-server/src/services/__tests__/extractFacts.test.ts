import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@workspace/db-prisma";
import { persistExtractedFacts, type FilePages } from "../documents/factExtractor";
import { generateEvidenceRequirements } from "../documents/evidenceGenerator";
import type { ClaimAnalysis } from "../claimmate";
import type { ExtractedPage } from "../documents/documentExtractor";

const runId = `t-facts-${Date.now()}`;
const created = { accounts: [] as string[], claims: [] as string[], files: [] as string[] };

const page = (n: number, text: string): ExtractedPage => ({ pageNumber: n, text, method: "pdf_text" });

let fixtureSeq = 0;
async function fixture() {
  const id = `${runId}-${++fixtureSeq}`;
  const owner = await prisma.account.create({
    data: { email: `${id}-owner@example.com`, name: "Owner" },
  });
  const insurer = await prisma.account.create({
    data: { email: `${id}-insurer@example.com`, name: "Insurer", isService: true, ownerId: owner.id },
  });
  const claim = await prisma.claim.create({
    data: { ownerId: owner.id, contactId: insurer.id, claimNumber: "CLM-T1" },
  });
  const file = await prisma.contactFile.create({
    data: {
      ownerId: owner.id, contactId: insurer.id, claimId: claim.id,
      filename: "policy.pdf", mimeType: "application/pdf", size: 10,
      data: new Uint8Array([1, 2, 3]),
    },
  });
  created.accounts.push(owner.id, insurer.id);
  created.claims.push(claim.id);
  created.files.push(file.id);
  return { owner, insurer, claim, file };
}

const analysis = (facts: NonNullable<ClaimAnalysis["facts"]>): ClaimAnalysis => ({
  summary: "s", rejectionReason: null, clauses: [], missingDocuments: [], deadlines: [],
  claimedAmount: null, offeredAmount: null, differences: [], questionsForInsurer: [],
  appealDraft: null, nextSteps: [], facts,
});

afterAll(async () => {
  await prisma.contactFile.deleteMany({ where: { id: { in: created.files } } });
  await prisma.claim.deleteMany({ where: { id: { in: created.claims } } });
  await prisma.account.deleteMany({ where: { id: { in: created.accounts } } });
});

describe("persistExtractedFacts", () => {
  it("marks facts verified only when the quote matches extracted page text", async () => {
    const { claim, file } = await fixture();
    const files: FilePages[] = [{
      fileId: file.id, filename: "policy.pdf",
      pages: [page(1, "Sum insured is Rs 5,00,000."), page(2, "Waiting period is 30 days.")],
    }];
    const result = await persistExtractedFacts({
      claimId: claim.id,
      analysis: analysis([
        { key: "sum_insured", value: "Rs 5,00,000", file: "policy.pdf", page: 1, quote: "Sum insured is Rs 5,00,000.", confidence: 0.9 },
        { key: "invented", value: "Rs 9,99,999", file: "policy.pdf", page: 1, quote: "Sum insured is Rs 9,99,999.", confidence: 0.9 },
        { key: "no_file", value: "x" },
      ]),
      files,
    });
    expect(result.created).toBe(2);
    expect(result.verified).toBe(1);
    expect(result.skipped).toBe(1);

    const rows = await prisma.extractedFact.findMany({ where: { claimId: claim.id }, orderBy: { factKey: "asc" } });
    expect(rows).toHaveLength(2);
    const verified = rows.find((r) => r.factKey === "sum_insured")!;
    expect(verified.verificationStatus).toBe("verified");
    expect(verified.sourcePage).toBe(1);
    expect(verified.fileId).toBe(file.id);
    const unverified = rows.find((r) => r.factKey === "invented")!;
    expect(unverified.verificationStatus).toBe("unverified");
  });

  it("finds the right file when the fact omits the filename", async () => {
    const { claim, file } = await fixture();
    const files: FilePages[] = [{
      fileId: file.id, filename: "discharge.pdf",
      pages: [page(3, "Patient discharged on 12 Jan 2026.")],
    }];
    await persistExtractedFacts({
      claimId: claim.id,
      analysis: analysis([
        { key: "discharge_date", value: "12 Jan 2026", quote: "Patient discharged on 12 Jan 2026." },
      ]),
      files,
    });
    const row = await prisma.extractedFact.findFirst({ where: { claimId: claim.id } });
    expect(row?.verificationStatus).toBe("verified");
    expect(row?.sourcePage).toBe(3);
  });
});

describe("generateEvidenceRequirements", () => {
  it("creates requirements once and dedupes on re-run", async () => {
    const { claim } = await fixture();
    const first = await generateEvidenceRequirements({ claimId: claim.id, missingDocuments: ["Hospital bill", "Discharge summary"] });
    const second = await generateEvidenceRequirements({ claimId: claim.id, missingDocuments: ["Hospital bill", "Discharge summary"] });
    expect(first).toBe(2);
    expect(second).toBe(0);
    const rows = await prisma.claimEvidenceRequirement.findMany({ where: { claimId: claim.id } });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.status === "missing" && r.source === "ai_proposed")).toBe(true);
  });
});
