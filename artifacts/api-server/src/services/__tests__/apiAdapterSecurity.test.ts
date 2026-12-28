import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiAdapter } from "../integrations/adapters/apiAdapter";

const { lookupMock, fetchMock } = vi.hoisted(() => ({
  lookupMock: vi.fn(),
  fetchMock: vi.fn(),
}));

vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));

const PUBLIC_IP = { address: "93.184.216.34", family: 4 };

function adapter(baseUrl: string) {
  return new ApiAdapter("insurer-1", {
    baseUrl,
    capabilities: { claimStatus: true },
    statusEndpoint: "/claims/{id}/status",
  }, null);
}

function jsonResponse(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
  return {
    status: init.status ?? 200,
    ok: (init.status ?? 200) >= 200 && (init.status ?? 200) < 300,
    headers: { get: (k: string) => init.headers?.[k.toLowerCase()] ?? null },
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  } as Response;
}

describe("apiAdapter SSRF protections", () => {
  const ORIGINAL_HOSTS = process.env.INSURER_API_ALLOWED_HOSTS;
  const ORIGINAL_FETCH = globalThis.fetch;

  beforeEach(() => {
    process.env.INSURER_API_ALLOWED_HOSTS = "api.partner.example";
    lookupMock.mockResolvedValue(PUBLIC_IP);
    fetchMock.mockResolvedValue(jsonResponse({ status: "ok" }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    if (ORIGINAL_HOSTS === undefined) delete process.env.INSURER_API_ALLOWED_HOSTS;
    else process.env.INSURER_API_ALLOWED_HOSTS = ORIGINAL_HOSTS;
    vi.unstubAllGlobals();
    globalThis.fetch = ORIGINAL_FETCH;
    vi.clearAllMocks();
  });

  it("rejects localhost destinations", async () => {
    await expect(adapter("https://localhost:8443").getClaimStatus("c1")).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects hosts that resolve to private IPs", async () => {
    lookupMock.mockResolvedValue({ address: "10.1.2.3", family: 4 });
    process.env.INSURER_API_ALLOWED_HOSTS = "internal.example";
    await expect(adapter("https://internal.example").getClaimStatus("c1")).rejects.toThrow(/disallowed address/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects non-allowlisted hosts", async () => {
    await expect(adapter("https://evil.example.com").getClaimStatus("c1")).rejects.toThrow(/not allowlisted/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects when no hosts are allowlisted", async () => {
    delete process.env.INSURER_API_ALLOWED_HOSTS;
    await expect(adapter("https://api.partner.example").getClaimStatus("c1")).rejects.toThrow(/allowlisted/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects non-https base URLs", async () => {
    await expect(adapter("http://api.partner.example").getClaimStatus("c1")).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects base URLs with embedded credentials", async () => {
    await expect(adapter("https://user:pass@api.partner.example").getClaimStatus("c1")).rejects.toThrow(/credentials/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects base URLs with custom ports", async () => {
    await expect(adapter("https://api.partner.example:8443").getClaimStatus("c1")).rejects.toThrow(/port/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects absolute or protocol-relative endpoints", async () => {
    const a = adapter("https://api.partner.example");
    // Force an unsafe endpoint through the status template.
    (a as any).configuration = { baseUrl: "https://api.partner.example", capabilities: { claimStatus: true }, statusEndpoint: "https://evil.example.com/x" };
    await expect(a.getClaimStatus("c1")).rejects.toThrow(/relative path/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses redirects", async () => {
    fetchMock.mockResolvedValue(jsonResponse(null, { status: 302 }));
    await expect(adapter("https://api.partner.example").getClaimStatus("c1")).rejects.toThrow(/redirect/);
  });

  it("sends credentials only to the validated host and never follows redirects", async () => {
    process.env.PARTNER_KEY = "secret";
    const a = new ApiAdapter("insurer-1", {
      baseUrl: "https://api.partner.example",
      capabilities: { claimStatus: true },
    }, "env:PARTNER_KEY");
    await a.getClaimStatus("claim-9");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.partner.example/claims/claim-9/status");
    expect(init.redirect).toBe("manual");
    expect(init.headers.Authorization).toBe("Bearer secret");
    delete process.env.PARTNER_KEY;
  });

  it("rejects oversized responses", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse("x".repeat(2 * 1024 * 1024), { headers: { "content-length": String(2 * 1024 * 1024) } }),
    );
    await expect(adapter("https://api.partner.example").getClaimStatus("c1")).rejects.toThrow(/size limit/);
  });
});
