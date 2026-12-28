import { describe, expect, it, vi, beforeEach } from "vitest";

const { prisma } = vi.hoisted(() => {
  const prisma: any = {
    $transaction: vi.fn((fn: any) => fn(prisma)),
    insurerIntegration: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    insurerDirectory: { findUnique: vi.fn() },
    adminAuditEvent: { create: vi.fn() },
  };
  return { prisma };
});

vi.mock("@workspace/db-prisma", () => ({
  prisma,
  Prisma: { PrismaClientKnownRequestError: class extends Error { code = ""; } },
}));

import integrationsRouter from "../../routes/integrations";
import {
  updateIntegrationConfiguration,
  supportedAdapterKeys,
} from "../integrations/integrationManager";

function mockRes() {
  const res: any = {
    statusCode: 200,
    status(code: number) { this.statusCode = code; return this; },
    json: vi.fn(function (this: any, body: any) { this.body = body; return this; }),
  };
  return res;
}

function drive(method: string, url: string, body: any = {}, userId = "admin-1") {
  const req = { method, url, body, params: {}, query: {}, userId, headers: {} } as any;
  const res = mockRes();
  return new Promise<any>((resolve) => {
    (integrationsRouter as any).handle(req, res, () => resolve(res));
    setImmediate(() => setImmediate(() => resolve(res)));
  });
}

describe("admin integrations", () => {
  beforeEach(() => vi.clearAllMocks());

  it("PATCH rejects credential changes — rotation is a separate protected flow", async () => {
    const res = await drive("PATCH", "/i1", { credentialReference: "env:NEW_KEY" });
    expect(res.statusCode).toBe(400);
    expect(prisma.insurerIntegration.update).not.toHaveBeenCalled();
  });

  it("PATCH rejects smuggled credentials objects", async () => {
    const res = await drive("PATCH", "/i1", { credentials: [{ credentialReference: "env:X" }] });
    expect(res.statusCode).toBe(400);
  });

  it("GET /:id never exposes credential references or resolved secrets", async () => {
    prisma.insurerIntegration.findUnique.mockResolvedValue({
      id: "i1", adapterKey: "api", integrationType: "api",
      credentials: [
        { id: "cred1", credentialReference: "env:SUPER_SECRET_KEY", credentialType: "api_key", status: "active", expiresAt: null, lastRotatedAt: null },
      ],
      externalClaims: [],
    });
    const res = await drive("GET", "/i1");
    expect(res.statusCode).toBe(200);
    const payload = JSON.stringify(res.body);
    expect(payload).not.toContain("credentialReference");
    expect(payload).not.toContain("SUPER_SECRET_KEY");
    expect(payload).not.toContain("env:");
    // Safe metadata is still returned.
    expect(res.body.credentials[0]).toMatchObject({ credentialType: "api_key", status: "active" });
  });

  it("updateIntegrationConfiguration validates adapter, type, environment and capabilities", async () => {
    prisma.insurerIntegration.findUnique.mockResolvedValue({ id: "i1" });
    prisma.insurerIntegration.update.mockImplementation(async ({ data }: any) => ({ id: "i1", ...data }));

    await expect(updateIntegrationConfiguration("i1", { adapterKey: "not-an-adapter" }))
      .rejects.toThrow(/adapterKey/);
    await expect(updateIntegrationConfiguration("i1", { integrationType: "telepathy" }))
      .rejects.toThrow(/integrationType/);
    await expect(updateIntegrationConfiguration("i1", { environment: "lunar" }))
      .rejects.toThrow(/environment/);
    await expect(updateIntegrationConfiguration("i1", { capabilities: { mindReading: true } }))
      .rejects.toThrow(/unknown capability/);
    await expect(updateIntegrationConfiguration("i1", { capabilities: { eligibility: "yes" } }))
      .rejects.toThrow(/boolean/);
    expect(prisma.insurerIntegration.update).not.toHaveBeenCalled();
  });

  it("updateIntegrationConfiguration rejects secret-looking configuration keys", async () => {
    prisma.insurerIntegration.findUnique.mockResolvedValue({ id: "i1" });
    await expect(updateIntegrationConfiguration("i1", {
      configuration: { api_key: "sk-live-123" },
    })).rejects.toThrow(/not allowed/);
    await expect(updateIntegrationConfiguration("i1", {
      configuration: { nested: { client_secret: "x" } },
    })).rejects.toThrow(/not allowed/);
  });

  it("updateIntegrationConfiguration validates the insurer directory association", async () => {
    prisma.insurerIntegration.findUnique.mockResolvedValue({ id: "i1" });
    prisma.insurerDirectory.findUnique.mockResolvedValue(null);
    await expect(updateIntegrationConfiguration("i1", { insurerDirectoryId: "ghost" }))
      .rejects.toThrow(/insurerDirectoryId/);
  });

  it("a valid PATCH persists only whitelisted fields", async () => {
    prisma.insurerIntegration.findUnique.mockResolvedValue({ id: "i1" });
    prisma.insurerIntegration.update.mockImplementation(async ({ data }: any) => ({ id: "i1", ...data }));
    prisma.insurerDirectory.findUnique.mockResolvedValue({ id: "dir-1" });
    const updated = await updateIntegrationConfiguration("i1", {
      adapterKey: supportedAdapterKeys()[0],
      environment: "sandbox",
      capabilities: { eligibility: true },
      configuration: { endpoint: "https://example.com" },
    });
    expect(updated).toMatchObject({ id: "i1", environment: "sandbox" });
    expect(prisma.insurerIntegration.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "i1" },
      data: expect.objectContaining({
        adapterKey: supportedAdapterKeys()[0],
        environment: "sandbox",
      }),
    }));
  });
});
