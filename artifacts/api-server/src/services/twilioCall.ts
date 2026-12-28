/**
 * Real phone calls via Twilio Media Streams. Each phone stream is presented to the
 * browser-call server as if it were a browser socket, so lifecycle, memory and prompts are shared.
 */
import { createHmac, timingSafeEqual } from "crypto";
import { EventEmitter } from "events";
import jwt from "jsonwebtoken";
import { WebSocketServer, WebSocket } from "ws";
import { pcm16ToTwilioPayload, twilioPayloadToPcm16 } from "../lib/audioCodec";
import { logger } from "../lib/logger";
import { dtmfTones } from "../lib/dtmf";
import { handoffToolResponse } from "./handoff";

// Signed rather than stored, so any server instance can accept the stream. Deliberately has no
// `userId` claim and a separate audience, so it can never pass as a login token.
const AUDIENCE = "twilio-stream";
type Token = { uid: string; cid: string; clm?: string; pty?: string; to?: string; sid?: string; lang?: string };
const readToken = (token: string): Token | null => {
  try { return jwt.verify(token, process.env.JWT_SECRET!, { audience: AUDIENCE }) as Token; }
  catch { return null; }
};

export const normalizePhone = (v: unknown): string | null => {
  const n = String(v ?? "").replace(/[\s()-]/g, "");
  return /^\+[1-9]\d{7,14}$/.test(n) ? n : null;
};

const sign = (data: object, expiresIn: "15m" | "2h") => jwt.sign(data, process.env.JWT_SECRET!, { audience: AUDIENCE, expiresIn });
const publicBase = () => process.env.PUBLIC_BASE_URL!.replace(/\/$/, "");

/** Asks for consent before anything is streamed or transcribed. */
export function consentTwiml(token: string, ivr = "", language?: string): string {
  const action = `${publicBase()}/api/twilio/consent?token=${token}`;
  const say = language === "hi-IN"
    ? `<Say language="hi-IN">यह एक पॉलिसीधारक की ओर से ए आई सहायक की कॉल है। कॉल को लिखित रूप में दर्ज करने की अनुमति देने के लिए 1 दबाएँ, मना करने के लिए 2।</Say>`
    : `<Say>This call is from an A I assistant for a policyholder. To allow the call to be transcribed, press 1. Otherwise, hang up or press 2.</Say>`;
  // Preconfigured menu keys are sent before anything is streamed or transcribed.
  return `<Response>${ivr ? `<Play digits="${ivr}"/>` : ""}<Gather numDigits="1" timeout="10" actionOnEmptyResult="true" action="${action}">${say}</Gather></Response>`;
}

export function consentReply(token: string, digits: unknown, sid: unknown): string {
  const call = readToken(token);
  if (!call || digits !== "1") return "<Response><Say>Understood. Nothing was transcribed. Goodbye.</Say><Hangup/></Response>";
  const url = `${publicBase().replace(/^http/, "ws")}/media/twilio`;
  const stream = sign({ uid: call.uid, cid: call.cid, clm: call.clm, pty: call.pty, to: call.to, lang: call.lang, sid }, "15m");
  return `<Response><Connect><Stream url="${url}"><Parameter name="token" value="${stream}"/></Stream></Connect></Response>`;
}

export const verifyCallbackToken = readToken;

/** Twilio's scheme: HMAC-SHA1 of the exact public URL followed by the sorted POST fields. */
export function validTwilioSignature(path: string, body: Record<string, unknown>, signature: string | undefined): boolean {
  const key = process.env.TWILIO_AUTH_TOKEN;
  if (!key || !signature) return false;
  const data = Object.keys(body).sort().reduce((s, k) => s + k + String(body[k]), publicBase() + path);
  const expected = Buffer.from(createHmac("sha1", key).update(data).digest("base64"));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export async function dialContact(userId: string, contactId: string, to: string, claimId?: string, opts: { ivr?: string; language?: string; partyId?: string } = {}): Promise<string> {
  const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: auth, TWILIO_FROM_NUMBER: from, PUBLIC_BASE_URL: base } = process.env;
  if (!sid || !auth || !from || !base) throw new Error("Twilio is not configured (see .env.example)");
  // Only approved numbers can be dialled, so a signed-up stranger cannot spend your Twilio balance.
  const allowed = (process.env.TWILIO_ALLOWED_NUMBERS ?? "").split(",").map(normalizePhone);
  if (!allowed.includes(to)) throw new Error("Number is not in TWILIO_ALLOWED_NUMBERS");

  const token = sign({ uid: userId, cid: contactId, clm: claimId, pty: opts.partyId, to, lang: opts.language }, "2h");
  const params = new URLSearchParams({
    To: to, From: from, Twiml: consentTwiml(token, opts.ivr, opts.language), TimeLimit: "600",
    StatusCallback: `${publicBase()}/api/twilio/status?token=${token}`,
  });
  for (const e of ["initiated", "ringing", "answered", "completed"]) params.append("StatusCallbackEvent", e);

  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`${sid}:${auth}`).toString("base64")}` },
    body: params,
  });
  const body = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
  if (!res.ok || !body.sid) {
    throw new Error(body.message ?? `Twilio error ${res.status}`);
  }
  return body.sid;
}

/** Handoff on a phone call: the agent leaves and the insurer is dialled through to the owner's phone. */
async function transferToOwner(callSid: string): Promise<boolean> {
  const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: auth, TWILIO_OWNER_NUMBER } = process.env;
  const owner = normalizePhone(TWILIO_OWNER_NUMBER);
  if (!sid || !auth || !owner) return false;
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls/${encodeURIComponent(callSid)}.json`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`${sid}:${auth}`).toString("base64")}` },
    body: new URLSearchParams({ Twiml: `<Response><Say>One moment, connecting you now.</Say><Dial>${owner}</Dial></Response>` }),
  });
  return res.ok;
}

export function createTwilioStream(browserWss: WebSocketServer): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

  wss.on("connection", (twilio: WebSocket) => {
    let streamSid = "";
    let bridge: (EventEmitter & { send(data: string): void; close(): void }) | null = null;
    const toTwilio = (msg: object) => {
      if (twilio.readyState === WebSocket.OPEN) twilio.send(JSON.stringify({ ...msg, streamSid }));
    };
    const unauthenticated = setTimeout(() => twilio.close(), 10_000);

    twilio.on("message", (raw) => {
      let m: any;
      try { m = JSON.parse(raw.toString()); } catch { return; }

      if (m.event === "start" && !bridge) {
        const token = String(m.start?.customParameters?.token ?? "");
        const call = readToken(token);
        const callSid = String(m.start?.callSid ?? "");
        // The token is only good for the call whose consent produced it.
        if (!call || !m.start?.streamSid || call.sid !== callSid) { twilio.close(); return; }
        clearTimeout(unauthenticated);
        streamSid = m.start.streamSid;

        bridge = Object.assign(new EventEmitter(), {
          send: (data: string) => {
            const out = JSON.parse(data);
            if (out.type === "audio") {
              const b = Buffer.from(out.payload, "base64");
              const pcm = new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
              toTwilio({ event: "media", media: { payload: pcm16ToTwilioPayload(pcm) } });
            } else if (out.type === "interrupted") {
              toTwilio({ event: "clear" });
            } else if (out.type === "error") {
              logger.error({ message: out.message }, "twilio call failed to start");
              twilio.close();
            }
          },
          // Let queued speech finish: Twilio echoes the mark once playback reaches it.
          close: () => {
            toTwilio({ event: "mark", mark: { name: "bye" } });
            setTimeout(() => twilio.close(), 15_000);
          },
        });
        const phone = {
          sid: callSid,
          from: process.env.TWILIO_FROM_NUMBER,
          to: call.to,
          claimId: call.clm,
          claimPartyId: call.pty,
          language: call.lang,
          pressKeys: (digits: string) => toTwilio({ event: "media", media: { payload: pcm16ToTwilioPayload(dtmfTones(digits), 8000, 8000) } }),
          transfer: async () => handoffToolResponse((await transferToOwner(callSid)) ? "owner_joined" : "owner_unavailable"),
        };
        browserWss.emit("connection", bridge, { userId: call.uid, phone });
        bridge.emit("message", JSON.stringify({ type: "start", contactId: call.cid }));
      } else if (m.event === "media" && bridge) {
        const pcm = twilioPayloadToPcm16(m.media.payload, 8000, 16000);
        const payload = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64");
        bridge.emit("message", JSON.stringify({ type: "audio", payload }));
      } else if (m.event === "stop") {
        twilio.close();
      } else if (m.event === "mark" && m.mark?.name === "bye") {
        twilio.close();
      }
    });

    twilio.on("close", () => { clearTimeout(unauthenticated); bridge?.emit("close"); });
    twilio.on("error", (err) => logger.error({ err }, "twilio stream error"));
  });
  return wss;
}
