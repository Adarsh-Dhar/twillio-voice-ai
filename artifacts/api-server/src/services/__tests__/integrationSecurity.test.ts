import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Prisma is faked — these tests check authorization boundaries and response
// shaping, not the database.
const { integrationRecord } = vi.hoisted(() => ({
  integrationRecord: {
    id: "int-1",
    insurerDirectoryId: "dir-1",
    insurerContactId: "contact-1",
    integrationType: "api",
    adapterKey: "api",
    status: "active",
    environment: "sandbox",
    capabilities: {},
    configuration: { baseUrl: "https://api.partner.example" },
    insurerDirectory: { id: "dir-1", legalName: "Partner", displayName: "Partner" },
    credentials: [
      {
        id: "cred-1",
        credentialType: "api_key",
        status: "active",
        expiresAt: null,
        lastRotatedAt: null,
        credentialReference: "env:PARTNER_API_KEY",
      },
    ],
    externalClaims: [],
  },
}));

vi.mock("@workspace/db-prisma", () => ({
  prisma: {
    insurerIntegration: {
      findMany: async () => [],
      findUnique: async () => integrationRecord,
      create: async ({ data }: any) => ({ id: "int-new", ...data, credentials: [] }),
      update: async ({ data }: any) => ({ id: "int-1", ...data }),
    },
    claim: {
      findUnique: async () => ({
        id: "claim-1",
        contactId: "contact-1",
        policy: { insurerContactId: "contact-1", insurerDirectoryId: null },
      }),
    },
  },
}));

const ADMIN = "admin-account-1";

describe("integration security", () => {
  let server: ReturnType<ReturnType<typeof express>["listen"]>;
  let base = "";

  beforeAll(async () => {
    process.env.PLATFORM_ADMIN_ACCOUNT_IDS = ADMIN;
    const [{ default: integrationsRouter }, { default: claimIntegrationsRouter }, { requirePlatformAdmin }] =
      await Promise.all([
        import("../../routes/integrations"),
        import("../../routes/claimIntegrations"),
        import("../../lib/platformAdmin"),
      ]);
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.userId = String(req.headers["x-user"] ?? "");
      next();
    });
    app.use("/admin/integrations", requirePlatformAdmin, integrationsRouter);
    app.use(
      "/claims/:claimId/integrations",
      (_req: any, res: any, next: any) => {
        res.locals.claim = { id: "claim-1" };
        next();
      },
      claimIntegrationsRouter,
    );
    await new Promise<void>((done) => {
      server = app.listen(0, () => done());
    });
    base = `http://localhost:${(server.address() as { port: number }).port}`;
  });

  afterAll(() => {
    delete process.env.PLATFORM_ADMIN_ACCOUNT_IDS;
    server.close();
  });

  const call = (path: string, init: RequestInit = {}, user = "user-1") =>
    fetch(`${base}${path}`, {
      ...init,
      headers: { "content-type": "application/json", "x-user": user, ...(init.headers ?? {}) },
    });

  it("ordinary users cannot list global integrations", async () => {
    const res = await call("/admin/integrations");
    expect(res.status).toBe(403);
  });

  it("ordinary users cannot create an integration", async () => {
    const res = await call("/admin/integrations", {
      method: "POST",
      body: JSON.stringify({ integrationType: "api", adapterKey: "api" }),
    });
    expect(res.status).toBe(403);
  });

  it("ordinary users cannot disable an integration", async () => {
    const res = await call("/admin/integrations/int-1/status", {
      method: "PATCH",
      body: JSON.stringify({ status: "disabled" }),
    });
    expect(res.status).toBe(403);
  });

  it("admin allowlist grants access", async () => {
    const res = await call("/admin/integrations", {}, ADMIN);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it("never returns credential references", async () => {
    const res = await call("/admin/integrations/int-1", {}, ADMIN);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain("env:PARTNER_API_KEY");
    expect(body.credentials[0].credentialReference).toBeUndefined();
    expect(body.credentials[0].credentialType).toBe("api_key");
  });

  it("policyholders can still see their claim's insurer capabilities", async () => {
    const res = await call("/claims/claim-1/integrations");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.claimId).toBe("claim-1");
    expect(body.fallback?.adapterKey).toBe("manual");
  });
});
