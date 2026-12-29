import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@workspace/db-prisma";
import { buildClaimContext } from "../copilot/claimContext";
import { executeClaimTool } from "../copilot/claimToolExecutor";
import { CLAIM_TOOLS, CONSEQUENTIAL_TOOLS, READ_ONLY_TOOLS, PROPOSED_ACTION_TOOLS } from "../copilot/claimTools";

const runId = `t-entcopilot-${Date.now()}`;
const created = { accounts: [] as string[], claims: [] as string[] };
let seq = 0;

async function fixture() {
  const id = `${runId}-${++seq}`;
  const owner = await prisma.account.create({ data: { email: `${id}-o@example.com`, name: "Owner" } });
  const insurer = await prisma.account.create({
    data: { email: `${id}-i@example.com`, name: "Insurer", isService: true, ownerId: owner.id },
  });
  const claim = await prisma.claim.create({
    data: { ownerId: owner.id, contactId: insurer.id, claimNumber: `CLM-${id}`, claimType: "reimbursement" },
  });
  created.accounts.push(owner.id, insurer.id);
  created.claims.push(claim.id);
  return { owner, insurer, claim };
}

afterAll(async () => {
  await prisma.documentRequest.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimCopilotMessage.deleteMany({ where: { conversation: { claimId: { in: created.claims } } } });
  await prisma.claimCopilotConversation.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimAction.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimEvent.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claim.deleteMany({ where: { id: { in: created.claims } } });
  await prisma.account.deleteMany({ where: { id: { in: created.accounts } } });
});

describe("enterprise claim copilot tools", () => {
  it("exposes the full enterprise tool surface with correct permission classes", () => {
    for (const tool of [
      "evaluate_policy_coverage", "assess_claim_readiness", "get_insurer_capabilities",
      "get_external_claim_status", "compare_settlement", "get_valuation_benchmarks",
      "get_party_responsibilities", "list_document_requests", "get_document_requests",
      "get_coordination_status", "get_workflow_status", "get_workflow_history",
      "get_sla_deadlines", "recommend_next_action", "get_escalation_recommendations",
      "prepare_escalation", "prepare_document_request",
      "initiate_claim_call", "send_document_request",
      "schedule_claim_follow_up", "coordinate_claim",
    ]) {
      expect(CLAIM_TOOLS).toContain(tool);
    }
    // Read tools never mutate; proposals require approval; consequential tools
    // execute real actions but only within configured limits.
    for (const t of ["get_workflow_history", "get_sla_deadlines", "get_coordination_status", "get_valuation_benchmarks"]) {
      expect(READ_ONLY_TOOLS.has(t as any)).toBe(true);
      expect(PROPOSED_ACTION_TOOLS.has(t as any)).toBe(false);
    }
    expect(PROPOSED_ACTION_TOOLS.has("prepare_document_request")).toBe(true);
    expect(PROPOSED_ACTION_TOOLS.has("prepare_escalation")).toBe(true);
    for (const t of ["initiate_claim_call", "send_document_request", "schedule_claim_follow_up", "coordinate_claim"]) {
      expect(CONSEQUENTIAL_TOOLS.has(t as any)).toBe(true);
      expect(READ_ONLY_TOOLS.has(t as any)).toBe(false);
      expect(PROPOSED_ACTION_TOOLS.has(t as any)).toBe(false);
    }
  });

  it("enterprise read tools return claim-scoped data for the owner", async () => {
    const { owner, claim } = await fixture();
    const ctx = await buildClaimContext(owner.id, claim.id);
    expect(ctx).not.toBeNull();

    for (const [tool, args] of [
      ["get_workflow_status", {}],
      ["get_workflow_history", {}],
      ["get_sla_deadlines", {}],
      ["get_coordination_status", {}],
      ["list_document_requests", {}],
      ["get_document_requests", {}],
      ["get_party_responsibilities", {}],
      ["get_insurer_capabilities", {}],
      ["get_external_claim_status", {}],
      ["get_valuation_benchmarks", {}],
      ["recommend_next_action", {}],
      ["get_escalation_recommendations", {}],
    ] as const) {
      const res = await executeClaimTool(tool, args, ctx!, owner.id);
      expect(res.ok, `${tool} should succeed`).toBe(true);
      expect(res.citations).toBeInstanceOf(Array);
    }
  });

  it("rejects cross-claim document search (ownership enforced in the query)", async () => {
    const a = await fixture();
    const b = await fixture();
    const ctxA = await buildClaimContext(a.owner.id, a.claim.id);
    // searchDocuments re-verifies claim ownership — a foreign claim id finds nothing.
    const res = await executeClaimTool("search_claim_documents", { query: "bill" }, ctxA!, b.owner.id);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Claim not found/);
  });

  it("prepare_document_request creates a real request scoped to the claim", async () => {
    const { owner, claim } = await fixture();
    const ctx = await buildClaimContext(owner.id, claim.id);
    const res = await executeClaimTool("prepare_document_request", {
      title: "Hospital discharge summary",
      documentType: "discharge_summary",
    }, ctx!, owner.id);
    expect(res.ok).toBe(true);
    const requestId = (res.data as { requestId: string }).requestId;
    const request = await prisma.documentRequest.findUnique({ where: { id: requestId } });
    expect(request?.claimId).toBe(claim.id);
    expect(request?.title).toBe("Hospital discharge summary");
  });

  it("prepare_document_request rejects parties from other claims", async () => {
    const a = await fixture();
    const b = await fixture();
    const foreignParty = await prisma.claimParty.create({
      data: { claimId: b.claim.id, role: "hospital", name: "Other Hospital" },
    });
    const ctxA = await buildClaimContext(a.owner.id, a.claim.id);
    const res = await executeClaimTool("prepare_document_request", {
      title: "X", partyId: foreignParty.id,
    }, ctxA!, a.owner.id);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Party not found/);
    await prisma.claimParty.delete({ where: { id: foreignParty.id } });
  });
});
