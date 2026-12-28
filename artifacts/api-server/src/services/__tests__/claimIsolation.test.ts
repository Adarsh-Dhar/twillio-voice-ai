import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Prisma is faked, so this checks the route's ownership filters, not the database.
const writes = vi.fn();
vi.mock("@workspace/db-prisma", () => ({
  prisma: {
    claim: {
      findFirst: async ({ where }: any) => (where.id === "claim-a" && where.ownerId === "alice" ? { id: "claim-a", contactId: "c" } : null),
      update: writes, delete: writes,
    },
    contactFile: { findFirst: async ({ where }: any) => { expect(where.OR).toContainEqual({ claimId: "claim-a" }); return null; }, deleteMany: writes, create: writes },
    claimEvent: { findFirst: async () => null, create: writes },
  },
}));

describe("claim isolation", () => {
  let server: ReturnType<ReturnType<typeof express>["listen"]>;
  let base = "";
  beforeAll(async () => {
    const router = (await import("../../routes/claims")).default;
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => { req.userId = String(req.headers["x-user"]); next(); });
    app.use("/claims", router);
    await new Promise<void>((done) => { server = app.listen(0, () => done()); });
    base = `http://localhost:${(server.address() as { port: number }).port}/claims/claim-a`;
  });
  afterAll(() => { server.close(); });

  it.each([
    ["GET", ""], ["PATCH", ""], ["DELETE", ""], ["POST", "/archive"], ["POST", "/analyze"], ["POST", "/calls"],
    ["GET", "/documents/f"], ["DELETE", "/documents/f"], ["POST", "/documents"], ["POST", "/events/e/confirm"],
  ])("another user gets 404 for %s %s", async (method, path) => {
    const res = await fetch(base + path, { method, headers: { "x-user": "bob" } });
    expect(res.status).toBe(404);
    expect(writes).not.toHaveBeenCalled();
  });

  it("the owner cannot reach a file outside the claim", async () => {
    expect((await fetch(base + "/documents/other", { headers: { "x-user": "alice" } })).status).toBe(404);
  });
});
