import { callGeminiChat, GeminiApiError } from "../geminiText";
import { buildClaimContext, type ClaimContext } from "./claimContext";
import { CLAIM_TOOLS, isClaimTool } from "./claimTools";
import { executeClaimTool, type Citation, type ToolResult } from "./claimToolExecutor";
import { buildCitations } from "./claimCitationBuilder";
import { formatCopilotResponse, type CopilotResponse } from "./claimResponseFormatter";

const MAX_TOOL_ROUNDS = 4;
const MAX_HISTORY_TURNS = 12;

const SYSTEM = `You are ClaimMate's claim copilot for a health-insurance policyholder.
Answer ONLY from this claim's records and the tool results you retrieve. Never invent policy terms,
amounts, dates or document contents. If the records don't say, say so plainly.
Never claim an insurer acted unlawfully and never guarantee an appeal outcome.

You may request data with tools by replying with JSON ONLY in one of these shapes:
{"tool":"<name>","args":{...}} — to fetch more information
{"answer":"<your reply>","citations_note":"optional"} — final answer to the user

Available tools: ${CLAIM_TOOLS.join(", ")}
Tool argument hints:
- search_claim_documents: {"query": "keywords"}
- propose_claim_action: {"title": "...", "category": "document_submission|insurer_follow_up|hospital_follow_up|appeal|deadline|other", "description": "...", "dueAt": "ISO date or omit"}
- draft_claim_appeal: {"disputeId": "id or omit", "content": "full draft text"}
- compare_settlement: {"disputeId": "id or omit"}
- prepare_insurer_call: {} (prepares a briefing; never places a call)
- evaluate_policy_coverage: {"versionId": "optional policy version id"} (deterministic rule evaluation)
- assess_claim_readiness: {} (latest assessment) or {"run": true} (re-evaluate now)
- compare_policy_versions: {"a": "version id", "b": "version id"}
- get_insurer_capabilities / get_party_information / get_workflow_status / get_escalation_recommendations: {} (no args)
- initiate_claim_call: {"partyId": "optional party id — defaults to the insurer/TPA"}
- send_document_request: {"title": "...", "partyId": "optional", "description": "...", "documentType": "...", "dueAt": "ISO date or omit"}
- schedule_claim_follow_up: {"partyId": "optional", "dueAt": "ISO date or omit", "title": "optional"}
- coordinate_claim: {} (executes the coordination plan within configured limits)

Rules:
- Use tools when the context summary is insufficient. Do not call the same tool twice with the same args.
- propose_claim_action and draft_claim_appeal only create drafts/proposals for the user to approve — say so.
- initiate_claim_call places a real consent-first phone call to a claim party. It only succeeds when the party allows communication, the number is allowlisted, and daily/quiet-hour limits permit — if it returns callPlaced:false, relay the reason.
- send_document_request creates a document request AND its secure upload link; give the user the link to pass to the party.
- schedule_claim_follow_up creates an active insurer follow-up; the system will auto-dial the responsible party at the next reminder within the same limits.
- coordinate_claim runs the coordination plan now: it auto-creates secure upload links for pending requests and schedules overdue-party follow-ups.
- You cannot submit appeals to the insurer or change claim records directly. Appeals stay as drafts until the user sends them.
- Keep answers concise and concrete. Mention document names/pages when citing evidence.`;

function contextSummary(ctx: ClaimContext): string {
  return JSON.stringify({
    claim: ctx.claim,
    policy: ctx.policy
      ? { ...ctx.policy, clauses: ctx.policy.clauses.slice(0, 20) }
      : null,
    parties: ctx.parties,
    openActions: ctx.actions,
    evidence: ctx.evidence,
    facts: ctx.facts.slice(0, 40),
    disputes: ctx.disputes,
    recentEvents: ctx.events.slice(0, 10),
    documents: ctx.documents,
    recentCalls: ctx.calls,
  }).slice(0, 30_000);
}

export interface CopilotHistoryTurn {
  role: "user" | "assistant";
  content: string;
}

/** Runs the copilot loop: model -> optional tool calls -> final answer. All tools are allowlisted. */
export async function answerClaimQuestion(opts: {
  ownerId: string;
  claimId: string;
  userMessage: string;
  history?: CopilotHistoryTurn[];
}): Promise<CopilotResponse> {
  const ctx = await buildClaimContext(opts.ownerId, opts.claimId);
  if (!ctx) throw Object.assign(new Error("Claim not found"), { status: 404 });

  const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
    { role: "system", content: `${SYSTEM}\n\nCLAIM CONTEXT:\n${contextSummary(ctx)}` },
    ...(opts.history ?? []).slice(-MAX_HISTORY_TURNS).map((t) => ({
      role: t.role === "assistant" ? ("assistant" as const) : ("user" as const),
      content: t.content.slice(0, 8000),
    })),
    { role: "user", content: opts.userMessage.slice(0, 8000) },
  ];

  const citations: Citation[] = [];
  const toolCalls: { tool: string; ok: boolean }[] = [];
  const usedTools = new Set<string>();

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const res = await callGeminiChat({
      messages,
      temperature: 0.2,
      maxTokens: 2048,
      jsonResponse: true,
      purpose: "claim_copilot",
    });
    let parsed: any;
    try {
      parsed = JSON.parse(res.text);
    } catch {
      // Model answered in plain text despite json mode — treat as final answer.
      return formatCopilotResponse(res.text, buildCitations(citations), toolCalls);
    }

    if (typeof parsed?.answer === "string" && parsed.answer.trim()) {
      return formatCopilotResponse(parsed.answer, buildCitations(citations), toolCalls);
    }

    const tool = typeof parsed?.tool === "string" ? parsed.tool : null;
    if (!tool || !isClaimTool(tool)) {
      return formatCopilotResponse(
        typeof parsed?.answer === "string" ? parsed.answer : "I can only help with this claim's records. Try rephrasing.",
        buildCitations(citations),
        toolCalls,
      );
    }

    const args = parsed?.args && typeof parsed.args === "object" ? parsed.args : {};
    const dedupeKey = `${tool}:${JSON.stringify(args)}`;
    if (usedTools.has(dedupeKey)) {
      messages.push({ role: "user", content: `Tool ${tool} already ran with those arguments. Answer with {"answer": ...} now.` });
      continue;
    }
    usedTools.add(dedupeKey);

    let result: ToolResult;
    try {
      result = await executeClaimTool(tool, args, ctx, opts.ownerId);
    } catch (err) {
      result = { ok: false, citations: [], error: err instanceof Error ? err.message : "tool failed" };
    }
    toolCalls.push({ tool, ok: result.ok });
    citations.push(...result.citations);

    messages.push({
      role: "assistant",
      content: JSON.stringify({ tool, args }),
    });
    messages.push({
      role: "user",
      content: `TOOL RESULT (${tool}):\n${JSON.stringify(result.data ?? result.error).slice(0, 20_000)}\n\nContinue: call another tool or give the final {"answer": ...}.`,
    });
  }

  return formatCopilotResponse(
    "I gathered the claim details but couldn't compose a final answer. Please try again.",
    buildCitations(citations),
    toolCalls,
  );
}

export { GeminiApiError };
