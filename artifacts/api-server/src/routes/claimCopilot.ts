import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import { answerClaimQuestion } from "../services/copilot/claimCopilot";
import {
  approveCopilotPendingAction,
  listPendingActions,
  rejectCopilotPendingAction,
  PendingActionError,
} from "../services/copilot/copilotPendingActions";

// Mounted at /claims/:claimId/copilot — res.locals.claim is set by the parent router.
const router: IRouter = Router({ mergeParams: true });

async function ownedConversation(claimId: string, ownerId: string, conversationId: unknown) {
  return prisma.claimCopilotConversation.findFirst({
    where: { id: String(conversationId), claimId, ownerId },
  });
}

router.get("/conversations", asyncHandler(async (req, res) => {
  res.json(await prisma.claimCopilotConversation.findMany({
    where: { claimId: res.locals.claim.id, ownerId: req.userId! },
    orderBy: { updatedAt: "desc" },
    include: { _count: { select: { messages: true } } },
  }));
}, "Failed to load conversations"));

router.post("/conversations", asyncHandler(async (req, res) => {
  const title = typeof req.body?.title === "string" && req.body.title.trim()
    ? req.body.title.trim().slice(0, 200)
    : "New conversation";
  const convo = await prisma.claimCopilotConversation.create({
    data: { ownerId: req.userId!, claimId: res.locals.claim.id, title },
  });
  res.status(201).json(convo);
}, "Failed to create conversation"));

router.get("/conversations/:conversationId", asyncHandler(async (req, res) => {
  const convo = await ownedConversation(res.locals.claim.id, req.userId!, req.params.conversationId);
  if (!convo) { res.status(404).json({ error: "Conversation not found" }); return; }
  const messages = await prisma.claimCopilotMessage.findMany({
    where: { conversationId: convo.id },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
  res.json({ ...convo, messages });
}, "Failed to load conversation"));

router.post("/conversations/:conversationId/messages", asyncHandler(async (req, res) => {
  const convo = await ownedConversation(res.locals.claim.id, req.userId!, req.params.conversationId);
  if (!convo) { res.status(404).json({ error: "Conversation not found" }); return; }
  const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
  if (!content) { res.status(400).json({ error: "content is required" }); return; }
  if (content.length > 8000) { res.status(400).json({ error: "Message too long" }); return; }

  const history = await prisma.claimCopilotMessage.findMany({
    where: { conversationId: convo.id },
    orderBy: { createdAt: "desc" },
    take: 24,
    select: { role: true, content: true },
  });

  await prisma.claimCopilotMessage.create({
    data: { conversationId: convo.id, role: "user", content },
  });

  const answer = await answerClaimQuestion({
    ownerId: req.userId!,
    claimId: res.locals.claim.id,
    conversationId: convo.id,
    userMessage: content,
    history: history.reverse().map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content })),
  });

  const assistantMessage = await prisma.claimCopilotMessage.create({
    data: {
      conversationId: convo.id,
      role: "assistant",
      content: answer.answer,
      citations: answer.citations as object,
      toolName: answer.toolCalls.length ? answer.toolCalls.map((t) => t.tool).join(",") : null,
    },
  });
  await prisma.claimCopilotConversation.update({
    where: { id: convo.id },
    data: { updatedAt: new Date() },
  });

  res.json({ message: assistantMessage, citations: answer.citations, toolCalls: answer.toolCalls, pendingActions: answer.pendingActions ?? [] });
}, "Failed to answer"));

// ── Pending consequential-action approvals ─────────────────────────────────

router.get("/conversations/:conversationId/pending-actions", asyncHandler(async (req, res) => {
  const convo = await ownedConversation(res.locals.claim.id, req.userId!, req.params.conversationId);
  if (!convo) { res.status(404).json({ error: "Conversation not found" }); return; }
  const includeDecided = req.query.includeDecided === "1" || req.query.includeDecided === "true";
  res.json(await listPendingActions({
    ownerId: req.userId!,
    claimId: res.locals.claim.id,
    conversationId: convo.id,
    includeDecided,
  }));
}, "Failed to load pending actions"));

router.post("/conversations/:conversationId/pending-actions/:actionId/approve", asyncHandler(async (req, res) => {
  const convo = await ownedConversation(res.locals.claim.id, req.userId!, req.params.conversationId);
  if (!convo) { res.status(404).json({ error: "Conversation not found" }); return; }
  try {
    const { action, result } = await approveCopilotPendingAction({
      ownerId: req.userId!,
      claimId: res.locals.claim.id,
      conversationId: convo.id,
      actionId: String(req.params.actionId),
    });
    res.json({ action, result: result?.data ?? result?.error ?? null });
  } catch (err) {
    if (err instanceof PendingActionError) { res.status(err.status).json({ error: err.message }); return; }
    throw err;
  }
}, "Failed to approve action"));

router.post("/conversations/:conversationId/pending-actions/:actionId/reject", asyncHandler(async (req, res) => {
  const convo = await ownedConversation(res.locals.claim.id, req.userId!, req.params.conversationId);
  if (!convo) { res.status(404).json({ error: "Conversation not found" }); return; }
  try {
    res.json(await rejectCopilotPendingAction({
      ownerId: req.userId!,
      claimId: res.locals.claim.id,
      conversationId: convo.id,
      actionId: String(req.params.actionId),
    }));
  } catch (err) {
    if (err instanceof PendingActionError) { res.status(err.status).json({ error: err.message }); return; }
    throw err;
  }
}, "Failed to reject action"));

export default router;
