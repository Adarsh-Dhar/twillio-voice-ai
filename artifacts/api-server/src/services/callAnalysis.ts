import { buildClaimBlock } from "./claimmate";
import { prisma } from "@workspace/db-prisma";
import { generateOrchestratorText, type OrchestratorTextTurn } from "./geminiText";
import { logger } from "../lib/logger";
import { normalizeKnowledgeKey } from "../lib/utils";
import { extractJsonObject } from "../lib/extractJson";
import { notifyOwnerOfQuestion } from "./questionNotify";
import { buildOwnerInfoBlock, type OwnerInfoFact } from "./ownerInfo";

export function buildCallTimeContext(tz: string, now = new Date()): string {
  const defaultTz = process.env.DEFAULT_TIMEZONE || "Asia/Kolkata";
  const effectiveTz = (() => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return tz;
    } catch {
      return defaultTz;
    }
  })();

  const dateFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: effectiveTz, weekday: "long", year: "numeric", month: "long", day: "numeric" });
  const timeFormatter = new Intl.DateTimeFormat("en-US", { timeZone: effectiveTz, hour: "numeric", minute: "numeric", hour12: true });
  const tzFormatter = new Intl.DateTimeFormat("en-US", { timeZone: effectiveTz, timeZoneName: "long" });

  const dateStr = dateFormatter.format(now);
  const timeStr = timeFormatter.format(now);
  const tzName = tzFormatter.formatToParts(now).find((p) => p.type === "timeZoneName")?.value || effectiveTz;

  return `CURRENT DATE AND TIME: ${dateStr}, ${timeStr} (${tzName}). Resolve "today/tomorrow/next Tuesday" against this and repeat the exact calendar date back to confirm.`;
}

/** When the agent should bring the policyholder onto the line instead of only asking them a question. */
function buildHandoffBlock(policyholderName: string): string {
  return (
    `\n\nLIVE HANDOFF: if the stakes are high, call request_human_handoff so ${policyholderName} can speak to the insurer ` +
    `directly. Use it when the insurer insists on speaking with the policyholder, when an identity check cannot be passed, ` +
    `or when a settlement decision is above what you are allowed to agree to. Say ` +
    `"one moment, I'm connecting ${policyholderName}" first. If it returns owner_joined, say nothing more until told ` +
    `${policyholderName} has left. If it returns owner_unavailable, do not agree to anything: say ${policyholderName} will ` +
    `follow up and end the call with outcome needs_user. For ordinary questions, keep using ask_user.`
  );
}

/**
 * ClaimMate call prompt. Every call is an insurance-claim call: the agent speaks
 * for the policyholder and never for the insurer.
 */
export function buildAgentCallSystemInstruction({
  policyholderName,
  insurerName,
  direction,
  knowledgeFacts = [],
  timezone,
  ownerInfo = [],
}: {
  policyholderName: string;
  insurerName: string;
  direction: 'inbound' | 'outbound';
  knowledgeFacts?: Array<{ category: string; key: string; value: string }>;
  timezone: string;
  ownerInfo?: OwnerInfoFact[];
}): string {
  const action = direction === 'inbound' ? 'taking a call' : 'calling';
  return (
    `You are ClaimMate, an AI voice assistant for insurance claims, ${action} on behalf of ${policyholderName}, ` +
    `speaking with ${insurerName}, the insurer. ` +
    (direction === 'outbound'
      ? `At the start say you are an AI assistant calling on behalf of ${policyholderName}. `
      : '') +
    `IMPORTANT: You represent ONLY ${policyholderName} — never speak as if you are ${insurerName} or represent them. ` +
    `${insurerName} is the human on the other end of the line; ${policyholderName} is the policyholder you represent. ` +
    `Be warm, but direct and concise — this is a live phone conversation, not an email. Get to the point quickly, ` +
    `don't pad your sentences with filler, and don't repeat back what the other person just said. ` +
    `If you don't have enough information to commit to something, or the insurer can't give you something you need ` +
    `(e.g. a reference number or claim ID you don't have), say plainly that you'll need to check with ` +
    `${policyholderName} and get back to them — don't guess or invent details.\n\n` +
    `Reply in whatever language the other person speaks (English, Hindi, Odia).\n\n` +
    `GETTING PRECISE INFORMATION: always pin down an exact value before moving on — claim or reference numbers, ` +
    `dates, names, amounts. If the insurer genuinely doesn't have it on hand, confirm that plainly before moving on.\n\n` +
    `ENDING THE CALL: this call has a natural end point — don't drag it out. As soon as the purpose of the call is ` +
    `resolved (the insurer has said goodbye, confirmed there's nothing else, or the conversation has clearly wound ` +
    `down), say a brief, warm goodbye and then call the end_call function immediately in the same turn. If the ` +
    `insurer explicitly asks to end the call or hang up, do the same right away. Never call end_call before you've ` +
    `said goodbye out loud. Before saying goodbye, read back the pending actions, who owns each one and any dates ` +
    `the insurer gave you, so the policyholder has an accurate record.\n\n` +
    buildCallTimeContext(timezone) +
    `\n\nClaim facts on file:\n` +
    (knowledgeFacts.length
      ? knowledgeFacts.map((f) => `- (${f.category}) ${f.key}: ${f.value}`).join('\n')
      : '- (none on file)') +
    `\n\nThe claim facts above come from an automated reading of the policyholder's documents and earlier calls: ` +
    `present them as something to confirm, not as proven. ` +
    buildClaimBlock(policyholderName, knowledgeFacts) +
    ` If you need a fact or a decision you do not have, use ask_user; if unavailable, say ${policyholderName} will follow up. ` +
    `If the person objects to the call being transcribed, apologise and end it at once. ` +
    `When done, say goodbye, then call end_call with outcome info_gathered (needs_user if ${policyholderName} must act).` +
    buildOwnerInfoBlock(policyholderName, ownerInfo) +
    buildHandoffBlock(policyholderName)
  );
}

/**
 * Runs once per completed call. Reads the full transcript (Message rows
 * linked to this Call) and decides whether the agent needs to escalate to
 * the user, same decision shape as the old email flow.
 */
export async function analyzeCallForEscalation(callId: string): Promise<void> {
  const call = await prisma.call.findUnique({ where: { id: callId } });
  if (!call) return;

  if (call.outcome === "booked" || call.outcome === "rescheduled" || call.outcome === "cancelled" || call.outcome === "info_gathered") {
    await prisma.call.update({ where: { id: callId }, data: { isEnoughKnowledge: true } });
    return;
  }

  const existingQuery = await prisma.query.findFirst({ where: { callId } });
  if (existingQuery) {
    // A pending or expired query counts as not enough knowledge
    const isResolved = existingQuery.status === "answered" || existingQuery.status === "dismissed";
    await prisma.call.update({ where: { id: callId }, data: { isEnoughKnowledge: isResolved } });
    return;
  }

  if (call.outcome === "needs_user" && call.outcomeSummary) {
    const contact = await prisma.account.findUnique({ where: { id: call.contactId } });
    const query = await prisma.query.create({
      data: {
        question: call.outcomeSummary,
        status: "pending",
        conversationId: call.conversationId,
        contactId: call.contactId,
        isKnowledgeGap: true,
        callId: call.id,
        knowledgeKey: normalizeKnowledgeKey(call.outcomeSummary),
        knowledgeCategory: "fact",
      },
    });
    await prisma.call.update({ where: { id: callId }, data: { isEnoughKnowledge: false } });
    if (contact?.ownerId) {
      await notifyOwnerOfQuestion({
        ownerId: contact.ownerId,
        question: call.outcomeSummary,
        queryId: query.id,
        contactId: call.contactId,
      });
    }
    return;
  }

  const turns = await prisma.message.findMany({
    where: { callId },
    orderBy: { createdAt: "asc" },
  });

  if (turns.length === 0) {
    await prisma.call.update({ where: { id: callId }, data: { isEnoughKnowledge: true } });
    return;
  }

  const contact = await prisma.account.findUnique({ where: { id: call.contactId } });
  const facts = await prisma.contactKnowledge.findMany({
    where: { contactId: call.contactId, status: "active" },
    orderBy: { category: "asc" },
  });
  const task = call.taskId
    ? await prisma.task.findUnique({ where: { id: call.taskId }, select: { title: true, description: true } })
    : null;

  const knowledgeBlock =
    facts.length > 0
      ? "\n\nWhat the agent already knew about this contact:\n" +
        facts.map((f) => `- (${f.category}) ${f.key}: ${f.value}`).join("\n")
      : "";
  const existingKeys = facts.map((f) => f.key).join(", ");
  const taskBlock = task
    ? `\n\nTHE GOAL OF THIS CALL: "${task.title}"` + (task.description ? ` — ${task.description}` : "") +
      "\nJudge \"did the agent get what it needed\" against this goal."
    : "";

  // On a call, "user" rows are the external contact and "assistant" rows are the agent.
  // Label the speakers inside the text so the roles can't be misread.
  const transcript = turns
    .map((m) => `${m.role === "assistant" ? "AGENT" : "INSURER"}: ${m.content}`)
    .join("\n");
  const orchestratorTurns: OrchestratorTextTurn[] = [{ role: "user", content: `Call transcript:\n${transcript}` }];

  // Deterministic fallback: check transcript for unresolved escalation patterns
  function extractFallbackQuestionFromTranscript(t: string): string | null {
    const lower = t.toLowerCase();
    // Pattern: "I will need to check with [name] and get back to you regarding [topic]"
    const checkWithMatch = t.match(/i will need to check with .+? and get back to you regarding (.+?)(?:\.|$)/i);
    if (checkWithMatch) {
      const topic = checkWithMatch[1].trim();
      return `What is ${topic}?`;
    }
    // Pattern: "check with [name] regarding [topic]"
    const checkRegardingMatch = t.match(/check with .+? regarding (.+?)(?:\.|$)/i);
    if (checkRegardingMatch) {
      const topic = checkRegardingMatch[1].trim();
      return `What is ${topic}?`;
    }
    return lower.includes("reference number") || lower.includes("claim number")
      ? "What reference or claim number did the insurer give?"
      : null;
  }

  const systemText =
    "You are reviewing the transcript of a phone call your voice agent just completed on behalf of " +
    `your user, with ${contact?.name ?? "an insurer"}. AGENT is the voice agent; INSURER is the external person. Decide TWO things:\n\n` +
    "1. Did the agent get everything it needed during the call, or does it need to escalate something to your user?\n" +
    "   - Set isEnoughKnowledge to FALSE if the agent said it needs to check with the user, ask the user later, or get back to the insurer after checking.\n" +
    "   - Set isEnoughKnowledge to FALSE if the insurer asked a question the agent couldn't answer.\n" +
    "   - Set isEnoughKnowledge to TRUE only if the call concluded with a clear outcome or all necessary information was exchanged.\n" +
    "2. What was the outcome of the call? (info_gathered, needs_user, failed)\n\n" +
    (existingKeys ? `Existing knowledge keys for this contact: ${existingKeys}. If the gap is about an existing key, reuse it.\n\n` : "") +
    "If you need to create a new knowledge key, use a short snake_case key (3-41 characters, starts with a letter, only lowercase letters, numbers, and underscores).\n\n" +
    "When isEnoughKnowledge is false, provide a specific escalationQuestion that asks the user exactly what information is needed.\n\n" +
    "Return ONLY a JSON object, no markdown fences:\n" +
    "{\n" +
    '  "isEnoughKnowledge": boolean,   // REQUIRED\n' +
    '  "escalationQuestion": string | null,  // If isEnoughKnowledge is false, ask the specific question the user needs to answer\n' +
    '  "knowledgeKey": string | null,\n' +
    '  "knowledgeCategory": string | null,\n' +
    '  "outcome": "info_gathered" | "needs_user" | "failed" | null\n' +
    "}" +
    taskBlock +
    knowledgeBlock;

  const validOutcomes = ["info_gathered", "needs_user", "failed"] as const;
  let decided = false;
  let isEnoughKnowledge = true;
  let escalationQuestion: string | null = null;
  let knowledgeKey: string | null = null;
  let knowledgeCategory: string | null = null;
  let llmOutcome: string | null = null;

  for (let attempt = 0; attempt < 2 && !decided; attempt++) {
    try {
      const { text } = await generateOrchestratorText({
        systemInstructionText: systemText,
        turns: orchestratorTurns,
        jsonResponse: true,
        temperature: 0.1,
        maxTokens: 1500,
        purpose: "call_analysis",
      });
      const parsed = extractJsonObject(text) as {
        isEnoughKnowledge?: unknown;
        escalationQuestion?: unknown;
        knowledgeKey?: unknown;
        knowledgeCategory?: unknown;
        outcome?: unknown;
      };
      // A missing verdict is a failed parse, not "enough knowledge".
      if (typeof parsed.isEnoughKnowledge !== "boolean") {
        throw new SyntaxError("isEnoughKnowledge missing or not a boolean");
      }
      isEnoughKnowledge = parsed.isEnoughKnowledge;
      if (!isEnoughKnowledge) {
        escalationQuestion =
          (typeof parsed.escalationQuestion === "string" && parsed.escalationQuestion.trim()) ||
          `The call with ${contact?.name ?? "the insurer"} needs your input — can you review the transcript?`;
        knowledgeKey = normalizeKnowledgeKey((typeof parsed.knowledgeKey === "string" && parsed.knowledgeKey) || escalationQuestion);
        knowledgeCategory = (typeof parsed.knowledgeCategory === "string" && parsed.knowledgeCategory.trim()) || "fact";
      }
      llmOutcome =
        typeof parsed.outcome === "string" && (validOutcomes as readonly string[]).includes(parsed.outcome)
          ? parsed.outcome
          : null;
      decided = true;
    } catch (err) {
      logger.warn({ err, callId, attempt }, "callAnalysis: failed to get a valid escalation decision");
    }
  }

  if (!decided) {
    // Both attempts failed: try deterministic fallback from transcript
    const fallbackQuestion = extractFallbackQuestionFromTranscript(transcript);
    if (fallbackQuestion) {
      isEnoughKnowledge = false;
      escalationQuestion = fallbackQuestion;
      knowledgeKey = normalizeKnowledgeKey(fallbackQuestion);
      knowledgeCategory = "fact";
      logger.info({ callId, fallbackQuestion }, "callAnalysis: using deterministic fallback from transcript");
    } else {
      // No fallback found: ask the owner to look
      isEnoughKnowledge = false;
      escalationQuestion = `The call with ${contact?.name ?? "the insurer"} could not be analysed automatically — can you review the transcript?`;
      knowledgeKey = null;
      knowledgeCategory = null;
      logger.error({ callId }, "callAnalysis: analysis failed twice, escalating for manual review");
    }
  }

  await prisma.call.update({
    where: { id: callId },
    data: {
      isEnoughKnowledge,
      // Only fill the outcome if the agent didn't report one; callLifecycle applies it to the task afterwards.
      outcome: call.outcome || llmOutcome,
    },
  });

  if (!isEnoughKnowledge && escalationQuestion) {
    // Check for existing pending question to avoid duplicates
    // First check by callId to prevent duplicates for the same call
    const existingByCall = await prisma.query.findFirst({ where: { callId: call.id, status: "pending" } });
    // Then check by knowledgeKey or question text with contactId
    const existingByKeyOrText = knowledgeKey
      ? await prisma.query.findFirst({ where: { knowledgeKey, status: "pending", contactId: call.contactId } })
      : await prisma.query.findFirst({ where: { question: escalationQuestion, status: "pending", contactId: call.contactId } });
    const existing = existingByCall || existingByKeyOrText;

    if (!existing) {
      const query = await prisma.query.create({
        data: {
          question: escalationQuestion,
          status: "pending",
          conversationId: call.conversationId,
          contactId: call.contactId,
          isKnowledgeGap: true,
          knowledgeKey,
          knowledgeCategory,
          callId: call.id,
        },
      });
      logger.info({ callId, question: escalationQuestion }, "callAnalysis: created escalation query");

      if (contact?.ownerId) {
        await notifyOwnerOfQuestion({
          ownerId: contact.ownerId,
          question: escalationQuestion,
          queryId: query.id,
          contactId: call.contactId,
        });
      }
    }
  }
}
