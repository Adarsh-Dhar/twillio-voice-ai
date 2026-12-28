import { prisma } from "@workspace/db-prisma";
import { updateClaimFromCall } from "./claimRecord";
import { analyzeCallForEscalation } from "./callAnalysis";
import { askUserDuringCall, rejectLiveQueries } from "./liveEscalation";
import { normalizeEndCallArgs } from "./endCallArgs";
import { logger } from "../lib/logger";
import { requestHandoff, handoffToolResponse, endLiveHandoff, closeCallHandoffs, type HandoffRequestInfo } from "./handoff";

export interface EndCallArgs {
  outcome: "booked" | "rescheduled" | "cancelled" | "info_gathered" | "needs_user" | "failed";
  summary: string;
  confirmedAt?: string;
  confirmationRef?: string;
}

export function createCallLifecycle(opts: {
  callId: string;
  conversationId: string;
  ownerId: string;
  contactId: string;
  startedAt: Date;
  ownerTz?: string;
  contactName?: string;
  /** Owner preference: how long to wait for response (seconds). */
  ownerResponseTimeoutSec?: number;
  /** The room forwards a handoff request to owner sockets already inside the call. */
  onHandoffRequested?: (info: HandoffRequestInfo) => void;
  send: (msg: object) => void;
  closeSocket: () => void;
  getGemini: () => { close: () => void } | null;
  clearGemini: () => void;
}) {
  let audioEndsAt = Date.now();
  let ended = false;
  let turnLogQueue: Promise<void> = Promise.resolve();

  // Seconds the owner spent live on this call; > 0 means a human did part of the work.
  let handoffLiveSec = 0;

  // Hard cap: a model that never calls end_call must not hold the line forever.
  let capTimer: ReturnType<typeof setTimeout> | null = null;
  const capMinutes = Number(process.env.MAX_CALL_DURATION_MINUTES) || 0;
  if (capMinutes > 0) {
    const remainingMs = Math.max(opts.startedAt.getTime() + capMinutes * 60_000 - Date.now(), 0);
    capTimer = setTimeout(() => {
      logger.warn({ callId: opts.callId, capMinutes }, "callLifecycle: maximum call duration reached, hanging up");
      opts.send({ type: "call_ended", reason: "max_duration" });
      void end("agent", { outcome: "needs_user", summary: `Call hit the ${capMinutes}-minute limit and was ended automatically.` })
        .finally(() => opts.closeSocket());
    }, remainingMs);
    capTimer.unref?.();
  }

  const pendingTurns: Promise<void>[] = [];
  function logTurn(role: "user" | "assistant", content: string) {
    const write = writeTurn(role, content);
    pendingTurns.push(write.catch(() => {}));
    return write;
  }

  async function writeTurn(role: "user" | "assistant", content: string) {
    const currentConversationId = opts.conversationId;
    const currentCallId = opts.callId;

    turnLogQueue = turnLogQueue
      .then(async () => {
        await prisma.message.create({
          data: {
            role,
            content,
            time: "Now",
            conversationId: currentConversationId,
            callId: currentCallId,
          },
        });
      })
      .catch((err) => {
        logger.error({ err, role, currentConversationId }, "callLifecycle: failed to log turn");
      });
    await turnLogQueue;
  }

  function noteAudioOut(pcm24k: Int16Array) {
    audioEndsAt = Math.max(Date.now(), audioEndsAt) + (pcm24k.length / 24000) * 1000;
  }

  async function onEndCall(args: EndCallArgs) {
    opts.send({ type: "call_ended", reason: "agent" });
    const delay = Math.min(Math.max(audioEndsAt - Date.now() + 300, 300), 8000);
    await new Promise((resolve) => setTimeout(resolve, delay));
    await end("agent", args);
    opts.closeSocket();
  }

  async function end(by: "user" | "agent", rawArgs?: EndCallArgs) {
    if (ended) return;
    ended = true;
    if (capTimer) { clearTimeout(capTimer); capTimer = null; }
    // Model output is untrusted: validate before anything touches the DB.
    const args = rawArgs ? normalizeEndCallArgs(rawArgs) : undefined;

    // Close any handoff first: it tells us whether the owner took part in this call.
    const liveSec = await endLiveHandoff(opts.callId).catch(() => null);
    if (liveSec) handoffLiveSec += liveSec;
    await closeCallHandoffs(opts.callId).catch(() => {});
    const ownerTookOver = handoffLiveSec > 0;

    // If the owner spoke to the insurer live and the agent never reported an outcome, the human
    // dealt with it: record that instead of letting the analysis call it a failed attempt. The
    // human part of the call is not transcribed, so there is nothing for the analysis to read.
    const outcome: string | undefined = args?.outcome ?? (ownerTookOver ? "info_gathered" : undefined);
    const outcomeSummary =
      args?.summary ?? (ownerTookOver ? `Owner took over the call live for ${handoffLiveSec}s. That part was not transcribed.` : undefined);

    const gemini = opts.getGemini();
    if (gemini) {
      gemini.close();
      opts.clearGemini();
    }

    await Promise.all(pendingTurns); // post-call analysis reads these rows

    const endedAt = new Date();
    const durationSec = Math.round((endedAt.getTime() - opts.startedAt.getTime()) / 1000);

    try {
      await prisma.call.update({
        where: { id: opts.callId },
        data: {
          status: "completed",
          endedAt,
          durationSec,
          disconnectedBy: by,
          outcome,
          outcomeSummary,
          autonomous: false,
          confirmedAt: args?.confirmedAt ? new Date(args.confirmedAt) : null,
          confirmationRef: args?.confirmationRef,
        },
      });
    } catch (err) {
      // Never leave the row open: ended is already true, so nothing would retry.
      logger.error({ err, callId: opts.callId }, "callLifecycle: call update failed, closing minimally");
      await prisma.call.update({
        where: { id: opts.callId },
        data: { status: "completed", endedAt, durationSec, disconnectedBy: by, outcome: "failed" },
      }).catch((e) => logger.error({ err: e, callId: opts.callId }, "callLifecycle: minimal close failed"));
    }

    await rejectLiveQueries(opts.callId);

    // Analyse FIRST: if the agent never called end_call, the analysis fills in call.outcome.
    await analyzeCallForEscalation(opts.callId).catch((err) =>
      logger.error({ err, callId: opts.callId }, "callLifecycle: post-call analysis failed")
    );

    await updateClaimFromCall(opts.callId).catch((err) =>
      logger.error({ err, callId: opts.callId }, "callLifecycle: claim update failed")
    );
  }

  async function onGeminiClosed() {
    await end("agent", { outcome: "failed", summary: "Voice session dropped" });
  }

  async function onAskUser(args: { question: string; knowledgeKey?: string; knowledgeCategory?: string }) {
    return askUserDuringCall({
      callId: opts.callId,
      conversationId: opts.conversationId,
      contactId: opts.contactId,
      ownerId: opts.ownerId,
      ...args,
      timeoutMs: opts.ownerResponseTimeoutSec ? opts.ownerResponseTimeoutSec * 1000 : undefined,
    });
  }

  /** request_human_handoff: waits for the owner (HANDOFF_TIMEOUT_MS), then tells the model what happened. */
  async function onHandoff(args: { reason: string; summary?: string }): Promise<Record<string, unknown>> {
    const result = await requestHandoff({
      callId: opts.callId,
      ownerId: opts.ownerId,
      contactName: opts.contactName ?? "",
      reason: args?.reason,
      summary: args?.summary,
      onRequested: opts.onHandoffRequested,
      timeoutMs: opts.ownerResponseTimeoutSec ? opts.ownerResponseTimeoutSec * 1000 : undefined,
    });
    return handoffToolResponse(result);
  }

  /** Owner handed back: record the time and tell the agent to pick the conversation up again. */
  function onHandoffEnded(seconds: number, resume: (text: string) => void) {
    handoffLiveSec += seconds;
    resume(
      "[SYSTEM] Your user has finished speaking with the other person and has left the call. You are back in charge. " +
        "Briefly check with the other person what was settled, then continue your task, or finish with end_call and an accurate outcome.",
    );
  }

  return {
    logTurn,
    noteAudioOut,
    onEndCall,
    end,
    onGeminiClosed,
    onAskUser,
    onHandoff,
    onHandoffEnded,
  };
}
