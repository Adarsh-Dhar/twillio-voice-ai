import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@workspace/db-prisma";
import { buildClaimContext } from "../copilot/claimContext";
import { executeClaimTool } from "../copilot/claimToolExecutor";

const runId = `t-copilot-search-${Date.now()}`;
const created = {
  accounts: [] as string[],
  claims: [] as string[],
  files: [] as string[],
  policies: [] as string[],
};
let seq = 0;

const POLICY_TEXT =
  "The policy covers hospitalization subject to the specified waiting periods and exclusions.";

async function addPage(fileId: string, text: string, pageNumber = 1) {
  await prisma.documentPage.create({
    data: {
      fileId,
      pageNumber,
      textContent: text,
      extractionMethod: "pdf_text",
    },
  });
}

async function fixture() {
  const id = `${runId}-${++seq}`;
  const owner = await prisma.account.create({ data: { email: `${id}-o@example.com`, name: "Owner" } });
  const insurer = await prisma.account.create({
    data: { email: `${id}-i@example.com`, name: "Insurer", isService: true, ownerId: owner.id },
  });
  const policy = await prisma.insurancePolicy.create({
    data: { ownerId: owner.id, insurerContactId: insurer.id, policyNumber: `POL-${id}` },
  });
  const claim = await prisma.claim.create({
    data: { ownerId: owner.id, contactId: insurer.id, policyId: policy.id, claimNumber: `CLM-${id}` },
  });
  created.accounts.push(owner.id, insurer.id);
  created.claims.push(claim.id);
  created.policies.push(policy.id);
  return { owner, insurer, claim, policy };
}

async function addFile(opts: {
  ownerId: string;
  contactId: string;
  filename: string;
  claimId?: string | null;
  policyId?: string | null;
  documentType?: string;
  text?: string;
}) {
  const file = await prisma.contactFile.create({
    data: {
      ownerId: opts.ownerId,
      contactId: opts.contactId,
      claimId: opts.claimId ?? null,
      policyId: opts.policyId ?? null,
      filename: opts.filename,
      mimeType: "application/pdf",
      size: 10,
      data: new Uint8Array([1, 2, 3]),
      documentType: opts.documentType ?? null,
    },
  });
  created.files.push(file.id);
  if (opts.text) await addPage(file.id, opts.text);
  return file;
}

afterAll(async () => {
  await prisma.contactFile.deleteMany({ where: { id: { in: created.files } } });
  await prisma.insurancePolicy.deleteMany({ where: { id: { in: created.policies } } });
  await prisma.claim.deleteMany({ where: { id: { in: created.claims } } });
  await prisma.account.deleteMany({ where: { id: { in: created.accounts } } });
});

describe("claim copilot document search", () => {
  it("finds linked policy documents for the claim", async () => {
    const { owner, insurer, claim, policy } = await fixture();

    const policyFile = await addFile({
      ownerId: owner.id,
      contactId: insurer.id,
      filename: "health-policy.pdf",
      policyId: policy.id,
      documentType: "policy",
      text: POLICY_TEXT,
    });

    const context = await buildClaimContext(owner.id, claim.id);
    expect(context).not.toBeNull();

    const result = await executeClaimTool(
      "search_claim_documents",
      { query: "hospitalization waiting periods" },
      context!,
      owner.id
    );

    expect(result.ok).toBe(true);
    expect(result.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          file: "health-policy.pdf",
          page: 1,
          sourceType: "policy",
        }),
      ])
    );

    const citation = result.citations.find(
      (c) => c.fileId === policyFile.id
    );
    expect(citation?.page).toBe(1);
  });

  it("still finds ordinary claim documents", async () => {
    const { owner, insurer, claim } = await fixture();

    await addFile({
      ownerId: owner.id,
      contactId: insurer.id,
      filename: "hospital-bill.pdf",
      claimId: claim.id,
      documentType: "claim_document",
      text: "Itemized hospital bill for the admitted patient stay.",
    });

    const context = await buildClaimContext(owner.id, claim.id);
    const result = await executeClaimTool(
      "search_claim_documents",
      { query: "hospital bill" },
      context!,
      owner.id
    );

    expect(result.ok).toBe(true);
    expect(result.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          file: "hospital-bill.pdf",
          sourceType: "claim",
        }),
      ])
    );
  });

  it("never returns another user's policy documents", async () => {
    const { owner, insurer, claim } = await fixture();
    const other = await fixture();

    const otherPolicyFile = await addFile({
      ownerId: other.owner.id,
      contactId: other.insurer.id,
      filename: "other-health-policy.pdf",
      policyId: other.policy.id,
      documentType: "policy",
      text: POLICY_TEXT,
    });

    // Even attaching the foreign file to nothing searchable, the search on
    // this claim must not surface it.
    const context = await buildClaimContext(owner.id, claim.id);
    const result = await executeClaimTool(
      "search_claim_documents",
      { query: "hospitalization waiting periods" },
      context!,
      owner.id
    );

    expect(result.ok).toBe(true);
    const files = (result.data as Array<{ file: string; fileId: string }>).map(
      (d) => d.fileId
    );
    expect(files).not.toContain(otherPolicyFile.id);

    // Sanity: insurer/contactId of the foreign file belongs to the other owner.
    expect(otherPolicyFile.ownerId).toBe(other.owner.id);
    expect(insurer.id).not.toBe(other.insurer.id);
  });
});
