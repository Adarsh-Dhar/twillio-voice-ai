import { describe, expect, it, vi, beforeEach } from "vitest";

const { prisma, tx } = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    insurerIntegration: { findUnique: vi.fn() },
    integrationCredential: { updateMany: vi.fn(), create: vi.fn() },
    adminAuditEvent: { create: vi.fn() },
  };
  return {
    tx,
    prisma: {
      $transaction: vi.fn((fn: any) => fn(tx)),
      insurerIntegration: { findUnique: vi.fn(), findMany: vi.fn() },
      adminAuditEvent: { create: vi.fn() },
    },
  };
});

vi.mock("@workspace/db-prisma", () => ({
  prisma,
  Prisma: { PrismaClientKnownRequestError: class extends Error { code = ""; } },
}));

import { rotateIntegrationCredential, createIntegration } from "../integrations/integrationManager";
import integrationsRouter from "../../routes/integrations";

function mockRes() {
  const res: any = {
    statusCode: 200,
    status(code: number) { this.statusCode = code; return this; },
    json: vi.fn(function (this: any, body: any) { this.body = body; return this; }),
  };
  return res;
}

function drive(method: string, url: string, body: any = {}, params: any = {}) {
  const req = { method, url, body, params, query: {}, userId: "admin-1", headers: {} } as any;
  const res = mockRes();
  return new Promise<any>((resolve) => {
    (integrationsRouter as any).handle(req, res, () => resolve(res));
    setImmediate(() => setImmediate(() => resolve(res)));
  });
}

describe("rotateIntegrationCredential", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx.$queryRaw.mockResolvedValue([{ id: "int-1" }]);
    tx.integrationCredential.updateMany.mockResolvedValue({ count: 1 });
    tx.integrationCredential.create.mockImplementation(async ({ data, select }: any) => ({
      id: "cred-new", credentialType: data.credentialType, status: "active",
      expiresAt: data.expiresAt ?? null, lastRotatedAt: data.lastRotatedAt,
    }));
  });

  it("creates a new active credential and revokes the previous one atomically", async () => {
    const cred = await rotateIntegrationCredential("int-1", {
      credentialReference: "env:NEW_INSURER_KEY",
      credentialType: "api_key",
    });
    expect(tx.integrationCredential.updateMany).toHaveBeenCalledWith({
      where: { integrationId: "int-1", status: "active" },
      data: { status: "revoked" },
    });
    expect(tx.integrationCredential.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        integrationId: "int-1",
        credentialReference: "env:NEW_INSURER_KEY",
        status: "active",
      }),
    }));
    // Only safe metadata is returned — never the reference.
    expect(cred).not.toHaveProperty("credentialReference");
    expect(cred).toMatchObject({ credentialType: "api_key", status: "active" });
  });

  it("rejects invalid credential references before touching the database", async () => {
    await expect(rotateIntegrationCredential("int-1", {
      credentialReference: "not-a-reference",
      credentialType: "api_key",
    })).rejects.toThrow(/credentialReference/);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects raw credential-looking values", async () => {
    await expect(rotateIntegrationCredential("int-1", {
      credentialReference: "sk-live-abcdef1234567890abcdef",
      credentialType: "api_key",
    })).rejects.toThrow(/credentialReference/);
  });

  it("rejects unknown credential types", async () => {
    await expect(rotateIntegrationCredential("int-1", {
      credentialReference: "env:X",
      credentialType: "magic",
    })).rejects.toThrow(/credentialType/);
  });

  it("locks the parent integration row before revoking credentials", async () => {
    await rotateIntegrationCredential("int-1", {
      credentialReference: "env:NEW_INSURER_KEY",
      credentialType: "api_key",
    });
    expect(tx.$queryRaw).toHaveBeenCalled();
    const sql = JSON.stringify(tx.$queryRaw.mock.calls[0]);
    expect(sql).toContain("InsurerIntegration");
    expect(sql).toContain("FOR UPDATE");
  });

  it("fails when the integration does not exist", async () => {
    tx.$queryRaw.mockResolvedValue([]);
    await expect(rotateIntegrationCredential("ghost", {
      credentialReference: "env:X",
      credentialType: "api_key",
    })).rejects.toThrow(/not found/i);
    expect(tx.integrationCredential.create).not.toHaveBeenCalled();
  });
});

describe("POST /admin/integrations/:id/credentials/rotate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx.$queryRaw.mockResolvedValue([{ id: "int-1" }]);
    tx.adminAuditEvent.create.mockResolvedValue({ id: "audit-1" });
    tx.integrationCredential.updateMany.mockResolvedValue({ count: 1 });
    tx.integrationCredential.create.mockImplementation(async ({ data }: any) => ({
      id: "cred-new", credentialType: data.credentialType, status: "active",
      expiresAt: null, lastRotatedAt: new Date(),
    }));
  });

  it("rotates a valid secret-manager reference and returns metadata only", async () => {
    const res = await drive("POST", "/int-1/credentials/rotate", {
      credentialReference: "sm://insurers/icici/api-key",
      credentialType: "api_key",
    }, { id: "int-1" });
    expect(res.statusCode).toBe(201);
    expect(JSON.stringify(res.body)).not.toContain("sm://");
    expect(res.body).toMatchObject({ credentialType: "api_key", status: "active" });
    // Audit is written inside the same transaction client.
    expect(tx.adminAuditEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "integration.credential.rotate" }),
    }));
  });

  it("an audit insertion failure fails the request instead of being swallowed", async () => {
    tx.adminAuditEvent.create.mockRejectedValue(new Error("audit store unavailable"));
    const res = await drive("POST", "/int-1/credentials/rotate", {
      credentialReference: "sm://insurers/icici/api-key",
      credentialType: "api_key",
    }, { id: "int-1" });
    // The mutation + audit share one transaction — the audit error
    // propagates and the whole rotation rolls back (500, not 201).
    expect(res.statusCode).toBe(500);
    expect(res.body?.error).toBeTruthy();
  });

  it("rejects raw secrets — only references are accepted", async () => {
    const res = await drive("POST", "/int-1/credentials/rotate", {
      credentialReference: "sk-live-abcdef1234567890abcdef1234",
      credentialType: "api_key",
    }, { id: "int-1" });
    expect(res.statusCode).toBe(400);
    expect(tx.integrationCredential.create).not.toHaveBeenCalled();
  });

  it("rejects missing credentialReference", async () => {
    const res = await drive("POST", "/int-1/credentials/rotate", {
      credentialType: "api_key",
    }, { id: "int-1" });
    expect(res.statusCode).toBe(400);
  });
});

describe("createIntegration hardening", () => {
  beforeEach(() => vi.clearAllMocks());

  it("rejects invalid environments instead of silently defaulting to sandbox", async () => {
    await expect(createIntegration({
      integrationType: "api", adapterKey: "api", environment: "lunar",
    })).rejects.toThrow(/environment/);
  });

  it("rejects unknown capability keys and non-boolean values", async () => {
    await expect(createIntegration({
      integrationType: "api", adapterKey: "api",
      capabilities: { mindReading: true } as any,
    })).rejects.toThrow(/unknown capability/);
    await expect(createIntegration({
      integrationType: "api", adapterKey: "api",
      capabilities: { eligibility: "yes" } as any,
    })).rejects.toThrow(/boolean/);
  });

  it("rejects secret-looking configuration keys", async () => {
    await expect(createIntegration({
      integrationType: "api", adapterKey: "api",
      configuration: { api_key: "sk-live-123" },
    })).rejects.toThrow(/not allowed/);
  });

  it("rejects unknown credential types", async () => {
    await expect(createIntegration({
      integrationType: "api", adapterKey: "api",
      credentialReference: "env:X", credentialType: "magic",
    })).rejects.toThrow(/credentialType/);
  });
});
