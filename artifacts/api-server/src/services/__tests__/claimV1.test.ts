import { describe, expect, it } from "vitest";
import { describeCall, mergeStatus } from "../callStatus";
import { parseClaimAnalysis, verifySources } from "../claimmate";
import { toolsFor } from "../geminiVoiceSession";
import { consentTwiml } from "../twilioCall";

describe("claim V1", () => {
  it("gives claim calls no booking tools", () => {
    expect(toolsFor(true, true).map((t) => t.name)).toEqual(["end_call", "ask_user", "request_human_handoff", "press_keys"]);
  });

  it("never moves a call backwards", () => {
    let s = mergeStatus(null, "completed");
    s = mergeStatus(s, "ringing");
    expect(s.callStatus).toBe("completed");
    expect(describeCall(mergeStatus(s, "consent_refused"))).toBe("Phone call: completed, consent refused");
  });

  it("sends menu keys before asking for consent", () => {
    process.env.PUBLIC_BASE_URL = "https://x.test";
    const xml = consentTwiml("t", "ww1");
    expect(xml.indexOf('<Play digits="ww1"/>')).toBeLessThan(xml.indexOf("<Gather"));
    expect(xml).not.toContain("<Stream");
  });

  it("drops invented sources and page numbers", () => {
    const raw = JSON.stringify({ summary: "s", clauses: [
      { file: "a.txt", quote: "Room rent capped", meaning: "m", page: 3 },
      { file: "ghost.pdf", quote: "x", meaning: "m", page: 1 },
    ] });
    const out = verifySources(parseClaimAnalysis(raw), raw, [{ name: "a.txt", mimeType: "text/plain", text: "Room  rent capped at 1%" }]);
    expect(out.clauses).toEqual([{ file: "a.txt", quote: "Room rent capped", meaning: "m", page: null, verified: true }]);
  });
});
