import { GoogleGenAI, Modality, Type } from "@google/genai";
import { logger } from "../lib/logger";
import { handoffToolResponse } from "./handoff";

const MODEL = process.env.GEMINI_LIVE_MODEL ?? "gemini-3.8-live";
// Native-audio models pick the language themselves; only set a code if explicitly configured.
const LANGUAGE_CODE = process.env.GEMINI_LIVE_LANGUAGE_CODE;

interface EndCallArgs {
  outcome: "info_gathered" | "needs_user" | "failed";
  summary: string;
  confirmationRef?: string;
}

const text = { type: Type.STRING };

const END_CALL = {
  name: "end_call",
  description: "End the claim call. Say goodbye first, then call this once.",
  parameters: {
    type: Type.OBJECT,
    required: ["outcome", "summary"],
    properties: {
      outcome: { type: Type.STRING, enum: ["info_gathered", "needs_user", "failed"] },
      summary: text,
      confirmationRef: text,
    },
  },
};

const ASK_USER = {
  name: "ask_user",
  description:
    "Ask the policyholder a question you cannot answer from the claim facts. Say 'one moment please' first. If the question is about a knowledge gap, provide a short snake_case knowledgeKey (3-41 characters, starts with a letter, only lowercase letters, numbers, and underscores).",
  parameters: {
    type: Type.OBJECT,
    required: ["question"],
    properties: {
      question: { type: Type.STRING },
      knowledgeKey: {
        type: Type.STRING,
        description: "Short snake_case key for this knowledge (3-41 chars, starts with letter, only lowercase letters, numbers, underscores). Reuse existing keys when possible.",
      },
      knowledgeCategory: { type: Type.STRING },
    },
  },
};

const REQUEST_HUMAN_HANDOFF = {
  name: "request_human_handoff",
  description:
    "Patch the policyholder into this live call so they can speak to the insurer directly. Use it when the stakes are high: an identity check you cannot pass, a settlement decision only they can make, or the insurer insists on speaking with the policyholder. Say 'one moment, I'm connecting them' FIRST. Returns owner_joined (then stay silent) or owner_unavailable (then end the call with needs_user).",
  parameters: {
    type: Type.OBJECT,
    required: ["reason"],
    properties: {
      reason: { type: Type.STRING, description: "One short sentence the policyholder will read on their phone: why they are needed" },
      summary: { type: Type.STRING, description: "Two sentences of context so they can pick up mid-conversation" },
    },
  },
};

export interface GeminiVoiceSession {
  sendAudio: (pcm16k: Int16Array) => void;
  /** Injects a text message into the live conversation (e.g. "your user has left, resume"). */
  sendText?: (text: string) => void;
  close: () => void;
}

const PRESS_KEYS = {
  name: "press_keys",
  description: "Press phone keypad keys in an automated menu (IVR). Listen to the whole menu first. Never enter payment or ID numbers you were not given.",
  parameters: { type: "OBJECT", properties: { digits: { type: "STRING", description: "Keys to press: 0-9, * or #" } }, required: ["digits"] },
};

/** ClaimMate calls get only claim tools: no calendar, booking or approval tools. */
export function toolsFor(keypad: boolean) {
  return [END_CALL, ASK_USER, REQUEST_HUMAN_HANDOFF, ...(keypad ? [PRESS_KEYS] : [])];
}

export async function openGeminiLiveSession(opts: {
  /** Used only by the test-mode fake driver to address a session from /_test/gemini/:callId. */
  callId?: string;
  systemInstructionText: string;
  onAudioOut: (pcm24k: Int16Array) => void;
  onUserTurnText: (text: string) => void;
  onAgentTurnText: (text: string) => void;
  onAskUser?: (args: { question: string; knowledgeKey?: string; knowledgeCategory?: string }) => Promise<string>;
  /** request_human_handoff. Resolves with the tool response; absent = handoff not supported here. */
  onHandoff?: (args: { reason: string; summary?: string }) => Promise<Record<string, unknown>>;
  onEndCallRequested?: (args: EndCallArgs) => void;
  /** The other person started talking over the agent: drop any queued audio. */
  onInterrupted?: () => void;
  /** Present on phone calls only: plays keypad tones into the line. */
  onDtmf?: (digits: string) => void;
  onClosed?: () => void;
}): Promise<GeminiVoiceSession> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY is not configured.");

  logger.info({ apiKeyLength: apiKey.length, model: MODEL }, "geminiVoiceSession: opening session");

  const client = new GoogleGenAI({ apiKey }) as any;

  let userTurnBuffer = "";
  let agentTurnBuffer = "";
  let sessionClosed = false;
  let closedByUs = false;
  // Set once the model calls end_call. We don't hang up mid-sentence — we
  // wait for the current turn (the goodbye) to finish streaming first, with
  // a fallback timer in case turnComplete never arrives.
  let endCallPending = false;
  let endCallFired = false; // guards against double-fire from turnComplete + fallback timer
  let endCallFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let endCallArgs: EndCallArgs | null = null;

  function requestEndCall() {
    if (endCallFired) return;
    endCallFired = true;
    if (endCallFallbackTimer) clearTimeout(endCallFallbackTimer);
    opts.onEndCallRequested?.(endCallArgs || { outcome: "failed", summary: "No reason provided" });
  }

  try {
    const session = await client.live.connect({
      model: MODEL,
      config: {
        responseModalities: [Modality.AUDIO],
        systemInstruction: { parts: [{ text: opts.systemInstructionText }] },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        ...(LANGUAGE_CODE ? { speechConfig: { languageCode: LANGUAGE_CODE } } : {}),
        tools: [{ functionDeclarations: toolsFor(!!opts.onDtmf) }],
      },
      callbacks: {
        onmessage: async (msg: any) => {
          if (sessionClosed) return;

          if (msg.serverContent?.interrupted) opts.onInterrupted?.();

          if (msg.toolCall?.functionCalls?.length) {
            const functionResponses = await Promise.all(
              msg.toolCall.functionCalls.map(async (fc: any) => {
                if (fc.name === "end_call") {
                  endCallArgs = fc.args as unknown as EndCallArgs;
                  endCallPending = true;
                  // Safety net: if turnComplete never arrives (e.g. the model
                  // considers the goodbye audio already sent), hang up anyway
                  // after a short grace period instead of leaving the call open.
                  if (endCallFallbackTimer) clearTimeout(endCallFallbackTimer);
                  endCallFallbackTimer = setTimeout(() => requestEndCall(), 4000);
                  return { id: fc.id, name: fc.name, response: { result: "ok" } };
                }
                if (fc.name === "press_keys") {
                  opts.onDtmf?.(String(fc.args?.digits ?? ""));
                  return { id: fc.id, name: fc.name, response: { result: "sent" } };
                }
                if (fc.name === "ask_user") {
                  const answer = await opts.onAskUser?.(fc.args as any).catch(() => "USER_UNAVAILABLE");
                  return { id: fc.id, name: fc.name, response: { answer: answer ?? "USER_UNAVAILABLE" } };
                }
                if (fc.name === "request_human_handoff") {
                  const result = opts.onHandoff
                    ? await opts.onHandoff(fc.args as any).catch(() => handoffToolResponse("owner_unavailable"))
                    : handoffToolResponse("owner_unavailable");
                  return { id: fc.id, name: fc.name, response: result };
                }
                return { id: fc.id, name: fc.name, response: { error: "unknown tool" } };
              })
            );
            try {
              session.sendToolResponse({
                functionResponses: functionResponses.map((r) => ({
                  ...r,
                  response: { status: "error" in r.response ? "error" : "ok", retryable: false, message: "Do not repeat a failed action more than once.", ...r.response },
                })),
              });
            } catch (err) {
              logger.error({ err }, "geminiVoiceSession: failed to send tool response");
            }
          }

          const inputTranscription = msg.serverContent?.inputTranscription?.text;
          if (inputTranscription) {
            userTurnBuffer += inputTranscription;
          }

          const outputTranscription = msg.serverContent?.outputTranscription?.text;
          if (outputTranscription) {
            agentTurnBuffer += outputTranscription;
          }

          const audioPart = msg.serverContent?.modelTurn?.parts?.find((p: any) => p.inlineData?.data);
          if (audioPart?.inlineData?.data) {
            const buf = Buffer.from(audioPart.inlineData.data, "base64");
            const pcm24k = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2));
            opts.onAudioOut(pcm24k);
          }

          if (msg.serverContent?.turnComplete) {
            const userText = userTurnBuffer.trim();
            const agentText = agentTurnBuffer.trim();

            if (userText) {
              opts.onUserTurnText(userText);
            }
            userTurnBuffer = "";

            if (agentText) {
              opts.onAgentTurnText(agentText);
            }
            agentTurnBuffer = "";

            if (endCallPending) requestEndCall();
          }
        },
        onerror: (err: any) => {
          logger.error({ err }, "geminiVoiceSession: live session error");
          if (err instanceof Error) {
            logger.error({ errorMessage: err.message, errorStack: err.stack }, "geminiVoiceSession: error details");
          } else {
            logger.error({ errorMessage: String(err) }, "geminiVoiceSession: error details");
          }
        },
        onclose: () => {
          sessionClosed = true;
          if (!closedByUs) opts.onClosed?.();
        },
      },
    });

    logger.info("geminiVoiceSession: session opened successfully");

    const flushTurns = () => {
      const user = userTurnBuffer.trim(), agent = agentTurnBuffer.trim();
      userTurnBuffer = agentTurnBuffer = "";
      if (user) opts.onUserTurnText(user);
      if (agent) opts.onAgentTurnText(agent);
    };

    return {
      sendAudio: (pcm16k: Int16Array) => {
        if (sessionClosed) {
          return;
        }
        try {
          session.sendRealtimeInput({
            audio: { data: Buffer.from(pcm16k.buffer, pcm16k.byteOffset, pcm16k.byteLength).toString("base64"), mimeType: "audio/pcm;rate=16000" },
          });
        } catch (err) {
          logger.error({ err }, "geminiVoiceSession: failed to send audio");
        }
      },
      sendText: (text: string) => {
        if (sessionClosed) return;
        try {
          session.sendClientContent({ turns: [{ role: "user", parts: [{ text }] }], turnComplete: true });
        } catch (err) {
          logger.error({ err }, "geminiVoiceSession: failed to send text");
        }
      },
      close: () => {
        flushTurns(); // hang-up mid-turn must not lose the last words
        closedByUs = true;
        sessionClosed = true;
        session.close();
      },
    };
  } catch (error) {
    logger.error({ error }, "geminiVoiceSession: failed to open session");
    throw error;
  }
}
