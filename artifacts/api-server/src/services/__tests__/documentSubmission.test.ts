import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiAdapter } from "../integrations/adapters/apiAdapter";

const { lookupMock, fetchMock } = vi.hoisted(() => ({
  lookupMock: vi.fn(),
  fetchMock: vi.fn(),
}));

vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));

const PUBLIC_IP = { address: "93.184.216.34", family: 4 };

function jsonResponse(body: unknown, init: { status?: number } = {}) {
  const status = init.status ?? 200;
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null },
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  } as unknown as Response;
}

function docAdapter(mode?: string) {
  return new ApiAdapter("insurer-1", {
    baseUrl: "https://api.partner.example",
    capabilities: { documentUpload: true },
    documentEndpoint: "/documents",
    ...(mode ? { documentUploadMode: mode } : {}),
  }, null);
}

const DOC = {
  claimId: "c1",
  externalClaimId: "EXT-9",
  document: {
    fileId: "f1", filename: "hospital_bill.pdf", mimeType: "application/pdf",
    size: 1234, sha256: "abc123", content: Buffer.from("%PDF-fake"),
  },
  documentType: "hospital_bill",
  idempotencyKey: "doc-up-c1-f1",
};

describe("ApiAdapter document submission", () => {
  const ORIGINAL_HOSTS = process.env.INSURER_API_ALLOWED_HOSTS;
  const ORIGINAL_FETCH = globalThis.fetch;

  beforeEach(() => {
    process.env.INSURER_API_ALLOWED_HOSTS = "api.partner.example";
    lookupMock.mockResolvedValue(PUBLIC_IP);
    fetchMock.mockResolvedValue(jsonResponse({ ok: true, reference: "doc-77" }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    if (ORIGINAL_HOSTS === undefined) delete process.env.INSURER_API_ALLOWED_HOSTS;
    else process.env.INSURER_API_ALLOWED_HOSTS = ORIGINAL_HOSTS;
    vi.unstubAllGlobals();
    globalThis.fetch = ORIGINAL_FETCH;
    vi.clearAllMocks();
  });

  it("refuses to pretend a filename is a document transfer", async () => {
    // No documented upload format configured → explicit unsupported.
    const res = await docAdapter().uploadDocument(DOC);
    expect(res.supported).toBe(false);
    expect(res.reason).toMatch(/multipart/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("multipart mode without document bytes cannot transfer", async () => {
    const res = await docAdapter("multipart").uploadDocument({
      ...DOC,
      document: { ...DOC.document, content: undefined },
    });
    expect(res.supported).toBe(false);
    expect(res.reason).toMatch(/content unavailable/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the actual document bytes as multipart to the validated host", async () => {
    const res = await docAdapter("multipart").uploadDocument(DOC);
    expect(res.supported).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.partner.example/documents");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    const form = init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get("claimId")).toBe("c1");
    expect(form.get("externalClaimId")).toBe("EXT-9");
    expect(form.get("documentType")).toBe("hospital_bill");
    expect(form.get("sha256")).toBe("abc123");
    expect(form.get("idempotencyKey")).toBe("doc-up-c1-f1");
    const file = form.get("file") as File;
    expect(file).toBeTruthy();
    expect(file.name).toBe("hospital_bill.pdf");
    expect(file.type).toBe("application/pdf");
    expect(await file.text()).toBe("%PDF-fake");
  });

  it("fails closed when the integration credential is unavailable", async () => {
    const adapter = new ApiAdapter("insurer-1", {
      baseUrl: "https://api.partner.example",
      capabilities: { documentUpload: true },
      documentEndpoint: "/documents",
      documentUploadMode: "multipart",
    }, "env:DEFINITELY_MISSING_CREDENTIAL_VAR");
    await expect(adapter.uploadDocument(DOC)).rejects.toThrow(/credential is not available/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
