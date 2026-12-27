import { describe, expect, it } from "vitest";
import { browserPayloadToPcm16, pcm16ToTwilioPayload, twilioPayloadToPcm16 } from "../../lib/audioCodec";

const base64 = (samples: number) => Buffer.from(new Int16Array(samples).fill(1000).buffer).toString("base64");

describe("audio rates (20 ms frames)", () => {
  it("gives Gemini 16 kHz from browser and phone", () => {
    expect(browserPayloadToPcm16(base64(320)).length).toBe(320);
    const phone = twilioPayloadToPcm16(Buffer.alloc(160, 0xff).toString("base64"), 8000, 16000);
    expect(browserPayloadToPcm16(Buffer.from(phone.buffer).toString("base64")).length).toBe(320);
  });
  it("turns 24 kHz Gemini output into 8 kHz mu-law", () => {
    expect(Buffer.from(pcm16ToTwilioPayload(new Int16Array(480)), "base64").length).toBe(160);
  });
});
