import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@workspace/db-prisma";
import { buildClaimContext } from "../copilot/claimContext";
import { executeClaimTool } from "../copilot/claimToolExecutor";
import {
  approveCopilotPendingAction,
  createCopilotPendingAction,
  listPendingActions,
  rejectCopilotPendingAction,
} from "../copilot/copilotPendingActions";

// Twilio is faked — no real calls are placed.
vi.mock("../twilioCall", async (importActual) => {
  const actual = await importActual<typeof import("../twilioCall")>();
  return { ...actual, dialContact: vi.fn(async () => `CA_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`) };
});

const runId = `t-pending-${Date.now()}`;
const created = { accounts: [] as string[], claims: [] as string[] };
let seq = 0;
const savedEnv: Record<string, string | undefined> = {};

async function fixture() {
  const id = `${runId}-${++seq}`;
  const owner = await prisma.account.create({ data: { email: `${id}-o@example.com`, name: "Owner" } });
  const insurer = await prisma.account.create({
    data: { email: `${id}-i@example.com`, name: "Insurer", isService: true, ownerId: owner.id },
  });
  const claim = await prisma.claim.create({ data: { ownerId: owner.id, contactId: insurer.id } });
  const party = await prisma.claimParty.create({
    data: {
      claimId: claim.id,
      name: "Billing Dept",
      role: "insurer",
      phone: "+15557654321",
      communicationAllowed: true,
    },
  });
  const conversation = await prisma.claimCopilotConversation.create({
    data: { ownerId: owner.id, claimId: claim.id, title: "test" },
  });
  created.accounts.push(owner.id, insurer.id);
  created.claims.push(claim.id);
  return { owner, insurer, claim, party, conversation };
}

beforeEach(() => {
  for (const k of ["CLAIM_AUTO_CALLS_ENABLED", "CLAIM_AUTO_CALLS_IN_TESTS"]) {
    if (!(k in savedEnv)) savedEnv[k] = process.env[k];
  }
  process.env.CLAIM_AUTO_CALLS_ENABLED = "true";
  process.env.CLAIM_AUTO_CALLS_IN_TESTS = "true";
});

afterAll(async () => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await prisma.claimCopilotMessage.deleteMany({ where: { conversation: { claimId: { in: created.claims } } } });
  await prisma.claimCopilotPendingAction.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.externalShare.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.documentRequestDelivery.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.documentRequest.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimAutoCallAttempt.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimCopilotConversation.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimParty.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimEvent.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimAction.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claim.deleteMany({ where: { id: { in: created.claims } } });
  await prisma.account.deleteMany({ where: { id: { in: created.accounts } } });
});

describe("copilot pending actions", () => {
  it("creates a pending action for a consequential tool and records a timeline event", async () => {
    const { owner, claim, party, conversation } = await fixture();
    const pending = await createCopilotPendingAction({
      ownerId: owner.id, claimId: claim.id, conversationId: conversation.id,
      toolName: "send_document_request",
      arguments: { title: "Discharge summary", partyId: party.id, documentType: "discharge_summary" },
    });
    expect(pending.status).toBe("pending");
    expect(pending.title).toBe("Request document from insurer: Billing Dept");
    expect(pending.expiresAt.getTime()).toBeGreaterThan(Date.now());

    const event = await prisma.claimEvent.findFirst({
      where: { claimId: claim.id, type: "system", summary: { contains: "awaiting approval" } },
      orderBy: { createdAt: "desc" },
    });
    expect(event).not.toBeNull();
  });

  it("rejects non-consequential tools and invalid arguments", async () => {
    const { owner, claim, conversation } = await fixture();
    await expect(
      createCopilotPendingAction({
        ownerId: owner.id, claimId: claim.id, conversationId: conversation.id,
        toolName: "get_claim_overview", arguments: {},
      }),
    ).rejects.toThrow(/require approval/);

    await expect(
      createCopilotPendingAction({
        ownerId: owner.id, claimId: claim.id, conversationId: conversation.id,
        toolName: "send_document_request",
        arguments: { title: "", partyId: "" },
      }),
    ).rejects.toThrow();
  });

  it("approval executes the tool exactly once and stores the result", async () => {
    const { owner, claim, party, conversation } = await fixture();
    const pending = await createCopilotPendingAction({
      ownerId: owner.id, claimId: claim.id, conversationId: conversation.id,
      toolName: "send_document_request",
      arguments: { title: "Itemized bill", partyId: party.id, documentType: "bill" },
    });

    const first = await approveCopilotPendingAction({
      ownerId: owner.id, claimId: claim.id, conversationId: conversation.id, actionId: pending.id,
    });
    expect(first.action.status).toBe("executed");
    expect(first.result?.ok).toBe(true);

    const requests = await prisma.documentRequest.findMany({ where: { claimId: claim.id } });
    expect(requests).toHaveLength(1);

    // Double-approve is a no-op: the request is not duplicated.
    const second = await approveCopilotPendingAction({
      ownerId: owner.id, claimId: claim.id, conversationId: conversation.id, actionId: pending.id,
    });
    expect(second.action.status).toBe("executed");
    expect(await prisma.documentRequest.count({ where: { claimId: claim.id } })).toBe(1);
  });

  it("rejection blocks later approval", async () => {
    const { owner, claim, conversation } = await fixture();
    const pending = await createCopilotPendingAction({
      ownerId: owner.id, claimId: claim.id, conversationId: conversation.id,
      toolName: "schedule_claim_follow_up", arguments: {},
    });
    const rejected = await rejectCopilotPendingAction({
      ownerId: owner.id, claimId: claim.id, conversationId: conversation.id, actionId: pending.id,
    });
    expect(rejected?.status).toBe("rejected");
    await expect(
      approveCopilotPendingAction({
        ownerId: owner.id, claimId: claim.id, conversationId: conversation.id, actionId: pending.id,
      }),
    ).rejects.toThrow(/rejected/);
  });

  it("expired actions cannot be approved", async () => {
    const { owner, claim, conversation } = await fixture();
    const pending = await createCopilotPendingAction({
      ownerId: owner.id, claimId: claim.id, conversationId: conversation.id,
      toolName: "coordinate_claim", arguments: {},
    });
    await prisma.claimCopilotPendingAction.update({
      where: { id: pending.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await expect(
      approveCopilotPendingAction({
        ownerId: owner.id, claimId: claim.id, conversationId: conversation.id, actionId: pending.id,
      }),
    ).rejects.toThrow(/expired/);
    const after = await prisma.claimCopilotPendingAction.findUnique({ where: { id: pending.id } });
    expect(after?.status).toBe("expired");
  });

  it("actions are scoped to their owner and conversation", async () => {
    const a = await fixture();
    const b = await fixture();
    const pending = await createCopilotPendingAction({
      ownerId: a.owner.id, claimId: a.claim.id, conversationId: a.conversation.id,
      toolName: "schedule_claim_follow_up", arguments: {},
    });
    // Another owner cannot see or approve it.
    expect(await listPendingActions({ ownerId: b.owner.id, claimId: b.claim.id, conversationId: b.conversation.id })).toHaveLength(0);
    await expect(
      approveCopilotPendingAction({
        ownerId: b.owner.id, claimId: a.claim.id, conversationId: a.conversation.id, actionId: pending.id,
      }),
    ).rejects.toThrow(/not found/);
  });

  it("consequential tools cannot execute without an approved pending action", async () => {
    const { owner, claim } = await fixture();
    const ctx = await buildClaimContext(owner.id, claim.id);
    const res = await executeClaimTool("initiate_claim_call", { partyId: "x" }, ctx!, owner.id);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/approved pending action/);
  });

  it("read-only tools still execute directly", async () => {
    const { owner, claim } = await fixture();
    const ctx = await buildClaimContext(owner.id, claim.id);
    const res = await executeClaimTool("get_claim_overview", {}, ctx!, owner.id);
    expect(res.ok).toBe(true);
  });
});
