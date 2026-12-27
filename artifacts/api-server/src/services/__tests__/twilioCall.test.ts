import { describe, it, expect } from "vitest";
import { EventEmitter } from "events";
import { WebSocketServer, WebSocket } from "ws";
import { createServer } from "http";
import { createHmac } from "crypto";
import jwt from "jsonwebtoken";
import { consentReply, createTwilioStream, validTwilioSignature, dialContact, normalizePhone } from "../twilioCall";

describe("twilioCall", () => {
  it("validates numbers", () => {
    expect(normalizePhone("+1 (415) 555-0123")).toBe("+14155550123");
    expect(normalizePhone("9876543210")).toBeNull();
  });

  it("checks Twilio signatures", () => {
    Object.assign(process.env, { TWILIO_AUTH_TOKEN: "t", PUBLIC_BASE_URL: "https://x.test" });
    const good = createHmac("sha1", "t").update("https://x.test/api/twilio/status?token=aCallSidCA1").digest("base64");
    expect(validTwilioSignature("/api/twilio/status?token=a", { CallSid: "CA1" }, good)).toBe(true);
    expect(validTwilioSignature("/api/twilio/status?token=a", { CallSid: "CA2" }, good)).toBe(false);
  });

  it("rejects a stream for another call", async () => {
    const wss = createTwilioStream(new EventEmitter() as unknown as WebSocketServer);
    const socket = Object.assign(new EventEmitter(), { closed: false, readyState: 1, send() {}, close() { this.closed = true; } });
    wss.emit("connection", socket);
    const reply = consentReply(jwt.sign({ uid: "u", cid: "c" }, process.env.JWT_SECRET!, { audience: "twilio-stream" }), "1", "CA1");
    const token = /value="([^"]+)"/.exec(reply)![1];
    socket.emit("message", JSON.stringify({ event: "start", start: { streamSid: "MZ1", callSid: "CA2", customParameters: { token } } }));
    expect(socket.closed).toBe(true);
    socket.emit("close");
  });

  it("bridges a dialled stream into the browser call server", async () => {
    Object.assign(process.env, { TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t", TWILIO_FROM_NUMBER: "+14155550100", PUBLIC_BASE_URL: "https://x.test", TWILIO_ALLOWED_NUMBERS: "+14155550123" });
    let twiml = "";
    const realFetch = global.fetch;
    global.fetch = (async (_u: unknown, init: any) => { twiml = init.body.get("Twiml"); return new Response('{"sid":"CA1"}'); }) as typeof fetch;
    await expect(dialContact("u", "c", "+19999999999")).rejects.toThrow("ALLOWED");
    await dialContact("u", "c", "+14155550123");
    global.fetch = realFetch;

    const browser = new EventEmitter();
    const got = new Promise<any[]>((resolve) => {
      browser.on("connection", (sock: EventEmitter, req: { userId: string }) => {
        const seen: any[] = [req.userId];
        sock.on("message", (d: string) => { seen.push(JSON.parse(d)); if (seen.length === 3) resolve(seen); });
      });
    });
    const server = createServer();
    const wss = createTwilioStream(browser as unknown as WebSocketServer);
    server.on("upgrade", (r, s, h) => wss.handleUpgrade(r, s, h, (ws) => wss.emit("connection", ws, r)));
    await new Promise<void>((r) => server.listen(0, r));
    const client = new WebSocket(`ws://localhost:${(server.address() as { port: number }).port}`);
    await new Promise((r) => client.on("open", r));
    const callToken = /token=([^"]+)/.exec(twiml)![1];
    expect(consentReply(callToken, "2", "CA1")).toContain("<Hangup/>");
    const token = /value="([^"]+)"/.exec(consentReply(callToken, "1", "CA1"))![1];
    client.send(JSON.stringify({ event: "start", start: { streamSid: "MZ1", callSid: "CA1", customParameters: { token } } }));
    client.send(JSON.stringify({ event: "media", media: { payload: Buffer.alloc(160, 0xff).toString("base64") } }));

    const [userId, start, audio] = await got;
    expect(userId).toBe("u");
    expect(start).toEqual({ type: "start", contactId: "c" });
    expect(audio.type).toBe("audio");
    client.close(); server.close();
  });
});
