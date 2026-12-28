import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@workspace/db-prisma";
import { buildClaimContext } from "../copilot/claimContext";
import { executeClaimTool } from "../copilot/claimToolExecutor";
import { isClaimTool, READ_ONLY_TOOLS, PROPOSED_ACTION_TOOLS } from "../copilot/claimTools";
import { buildCitations } from "../copilot/claimCitationBuilder";

const runId = `t-copilot-${Date.now()}`;
const created = { accounts: [] as string[], claims: [] as string[] };
let seq = 0;

async function fixture() {
  const id = `${runId}-${++seq}`;
  const owner = await prisma.account.create({ data: { email: `${id}-o@example.com`, name: "Owner" } });
  const insurer = await prisma.account.create({
    data: { email: `${id}-i@example.com`, name: "Insurer", isService: true, ownerId: owner.id },
  });
  const claim = await prisma.claim.create({
    data: { ownerId: owner.id, contactId: insurer.id, claimNumber: `CLM-${id}` },
  });
  created.accounts.push(owner.id, insurer.id);
  created.claims.push(claim.id);
  return { owner, insurer, claim };
}

afterAll(async () => {
  await prisma.claimCopilotMessage.deleteMany({ where: { conversation: { claimId: { in: created.claims } } } });
  await prisma.claimCopilotConversation.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimAction.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimEvent.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claim.deleteMany({ where: { id: { in: created.claims } } });
  await prisma.account.deleteMany({ where: { id: { in: created.accounts } } });
});

describe("claim copilot isolation", () => {
  it("returns no context for another user's claim", async () => {
    const a = await fixture();
    const b = await fixture();
    expect(await buildClaimContext(a.owner.id, b.claim.id)).toBeNull();
    expect(await buildClaimContext(b.owner.id, b.claim.id)).not.toBeNull();
  });

  it("tools are allowlisted and split read vs proposal", () => {
    expect(isClaimTool("get_claim_overview")).toBe(true);
    expect(isClaimTool("drop_database")).toBe(false);
    expect(READ_ONLY_TOOLS.has("get_claim_overview")).toBe(true);
    expect(PROPOSED_ACTION_TOOLS.has("propose_claim_action")).toBe(true);
    expect(PROPOSED_ACTION_TOOLS.has("get_claim_overview")).toBe(false);
  });

  it("read tools return claim-scoped data only", async () => {
    const { owner, claim } = await fixture();
    const ctx = await buildClaimContext(owner.id, claim.id);
    expect(ctx).not.toBeNull();
    const result = await executeClaimTool("get_claim_overview", {}, ctx!, owner.id);
    expect(result.ok).toBe(true);
    const data = result.data as { claim: { id: string } };
    expect(data.claim.id).toBe(claim.id);

    const missing = await executeClaimTool("get_missing_evidence", {}, ctx!, owner.id);
    expect(missing.ok).toBe(true);
  });

  it("propose_claim_action creates a proposed action scoped to the claim", async () => {
    const { owner, claim } = await fixture();
    const ctx = await buildClaimContext(owner.id, claim.id);
    const result = await executeClaimTool(
      "propose_claim_action",
      { title: "Send insurer the discharge summary", category: "document_submission" },
      ctx!, owner.id,
    );
    expect(result.ok).toBe(true);
    const actionId = (result.data as { actionId: string }).actionId;
    const action = await prisma.claimAction.findUnique({ where: { id: actionId } });
    expect(action?.claimId).toBe(claim.id);
    expect(action?.status).toBe("proposed");
    expect(action?.requiresApproval).toBe(true);
  });

  it("rejects unknown tools", async () => {
    const { owner, claim } = await fixture();
    const ctx = await buildClaimContext(owner.id, claim.id);
    const result = await executeClaimTool("exec_sql", {}, ctx!, owner.id);
    expect(result.ok).toBe(false);
  });

  it("dedupes citations", () => {
    const citations = buildCitations([
      { type: "document", id: "1", label: "a" },
      { type: "document", id: "1", label: "a dup" },
      { type: "action", id: "2", label: "b" },
    ]);
    expect(citations).toHaveLength(2);
  });
});
