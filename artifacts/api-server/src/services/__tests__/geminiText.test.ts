import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../../lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  callGeminiChat, generateOrchestratorText, getGeminiStats, isModelRejection, resetGeminiStats, GeminiApiError,
} from "../geminiText";

const ok = (content: string, extra: object = {}) =>
  new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 }, ...extra }), { status: 200 });
const err = (status: number, message: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error: { message } }), { status, headers });

describe("geminiText", () => {
  beforeEach(() => {
    process.env.GEMINI_API_KEY = "k";
    process.env.GEMINI_TEXT_MODEL = "req/model";
    process.env.GEMINI_TEXT_FALLBACK_MODEL = "fb/model";
    process.env.GEMINI_TEXT_RETRY_BASE_MS = "1";
    process.env.GEMINI_TEXT_MAX_RETRIES = "2";
    resetGeminiStats();
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("isModelRejection: only model-unavailable errors fall back", () => {
    expect(isModelRejection(404, "The model `req/model` does not exist")).toBe(true);
    expect(isModelRejection(403, "model not enabled for this key")).toBe(true);
    expect(isModelRejection(400, "invalid response_format for model X")).toBe(false);
    expect(isModelRejection(400, "max_tokens too large for model X")).toBe(false);
    expect(isModelRejection(400, "maximum context length exceeded for model X")).toBe(false);
    expect(isModelRejection(404, "route not found")).toBe(false);
    expect(isModelRejection(500, "model does not exist")).toBe(false);
  });

  it("returns text, model, usage and records metrics", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok("hello")));
    const r = await callGeminiChat({ messages: [{ role: "user", content: "hi" }] });
    expect(r).toMatchObject({ text: "hello", model: "req/model", usage: { promptTokens: 10, completionTokens: 5 } });
    const s = getGeminiStats();
    expect(s).toMatchObject({ requests: 1, successes: 1, fallbackCount: 0, promptTokens: 10, completionTokens: 5, lastModelUsed: "req/model" });
  });

  it("falls back when the model itself is rejected, and counts it", async () => {
    const f = vi.fn().mockResolvedValueOnce(err(404, "model req/model does not exist")).mockResolvedValueOnce(ok("from fallback"));
    vi.stubGlobal("fetch", f);
    const r = await callGeminiChat({ messages: [{ role: "user", content: "hi" }] });
    expect(r.model).toBe("fb/model");
    expect(JSON.parse((f.mock.calls[1][1] as any).body).model).toBe("fb/model");
    expect(getGeminiStats().fallbackCount).toBe(1);
  });

  it("does NOT fall back on a parameter error — it surfaces", async () => {
    const f = vi.fn().mockResolvedValue(err(400, "invalid response_format for model req/model"));
    vi.stubGlobal("fetch", f);
    await expect(callGeminiChat({ messages: [{ role: "user", content: "hi" }], jsonResponse: true })).rejects.toThrow(/response_format/);
    expect(f).toHaveBeenCalledTimes(1);
    expect(getGeminiStats().fallbackCount).toBe(0);
  });

  it("retries 429 and 5xx, then succeeds", async () => {
    const f = vi.fn().mockResolvedValueOnce(err(429, "slow down", { "retry-after": "0" })).mockResolvedValueOnce(err(503, "unavailable")).mockResolvedValueOnce(ok("done"));
    vi.stubGlobal("fetch", f);
    const r = await callGeminiChat({ messages: [{ role: "user", content: "hi" }] });
    expect(r.text).toBe("done");
    expect(f).toHaveBeenCalledTimes(3);
    expect(getGeminiStats().retries).toBe(2);
  });

  it("gives up after maxRetries and throws a retryable GeminiError", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => err(500, "boom")));
    await expect(callGeminiChat({ messages: [{ role: "user", content: "hi" }] })).rejects.toMatchObject({ name: "GeminiApiError", status: 500, retryable: true });
  });

  it("retries network errors / timeouts", async () => {
    const f = vi.fn().mockRejectedValueOnce(new Error("fetch failed")).mockResolvedValueOnce(ok("recovered"));
    vi.stubGlobal("fetch", f);
    expect((await callGeminiChat({ messages: [{ role: "user", content: "hi" }] })).text).toBe("recovered");
  });

  it("checks status before parsing: an HTML error page is a clean error, not a SyntaxError", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response("<html>Bad gateway</html>", { status: 502 })));
    const e = await callGeminiChat({ messages: [{ role: "user", content: "hi" }] }).catch((x) => x);
    expect(e).toBeInstanceOf(GeminiApiError);
    expect(e.status).toBe(502);
  });

  it("a partial reply cut off by max_tokens is returned with finishReason 'length' (caller decides)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: '{"a":' }, finish_reason: "length" }] }), { status: 200 })));
    const r = await callGeminiChat({ messages: [{ role: "user", content: "hi" }], jsonResponse: true });
    expect(r.finishReason).toBe("length");
    expect(getGeminiStats().truncated).toBe(1);
  });

  it("empty / reasoning-only / cut-off-before-answer replies throw OrchestratorEmptyResponseError with a reason", async () => {
    const body = (message: object, finish_reason = "stop") => new Response(JSON.stringify({ choices: [{ message, finish_reason }] }), { status: 200 });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(body({ content: "" })));
    await expect(callGeminiChat({ messages: [{ role: "user", content: "hi" }] })).rejects.toMatchObject({ name: "OrchestratorEmptyResponseError", reason: "empty" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(body({ content: null, reasoning_content: "thinking..." })));
    await expect(callGeminiChat({ messages: [{ role: "user", content: "hi" }] })).rejects.toMatchObject({ reason: "reasoning_only" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(body({ content: "" }, "length")));
    await expect(callGeminiChat({ messages: [{ role: "user", content: "hi" }] })).rejects.toMatchObject({ reason: "truncated" });
  });

  it("reports requestedModel and fellBack", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(err(404, "model req/model does not exist")).mockResolvedValueOnce(ok("x")));
    const r = await generateOrchestratorText({ systemInstructionText: "s", turns: [{ role: "user", content: "u" }] });
    expect(r).toMatchObject({ model: "fb/model", requestedModel: "req/model", fellBack: true, finishReason: "stop" });
  });

  it("generateOrchestratorText appends a user turn when history ends on the assistant, and forwards temperature/maxTokens", async () => {
    const f = vi.fn().mockResolvedValue(ok("x"));
    vi.stubGlobal("fetch", f);
    await generateOrchestratorText({ systemInstructionText: "sys", turns: [{ role: "assistant", content: "bye" }], temperature: 0, maxTokens: 16 });
    const body = JSON.parse((f.mock.calls[0][1] as any).body);
    expect(body.messages.at(-1).role).toBe("user");
    expect(body).toMatchObject({ temperature: 0, max_tokens: 16 });
  });
});
