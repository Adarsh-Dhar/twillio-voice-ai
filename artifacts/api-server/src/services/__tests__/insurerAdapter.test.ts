import { describe, expect, it } from "vitest";
import { ALL_CAPABILITIES_OFF, unsupported } from "../integrations/insurerAdapter";
import { adapterKeys, createAdapter } from "../integrations/integrationRegistry";
import { EdiAdapter } from "../integrations/adapters/ediAdapter";
import { SftpAdapter } from "../integrations/adapters/sftpAdapter";
import { ApiAdapter } from "../integrations/adapters/apiAdapter";

describe("insurer adapter contract", () => {
  it("unsupported() returns an explicit supported:false result", () => {
    const r = unsupported<{ supported: boolean; reason?: string }>("nope");
    expect(r.supported).toBe(false);
    expect(r.reason).toBe("nope");
  });

  it("ALL_CAPABILITIES_OFF disables every capability", () => {
    for (const v of Object.values(ALL_CAPABILITIES_OFF)) expect(v).toBe(false);
  });

  it("registry creates adapters for known keys and null for unknown", () => {
    for (const key of adapterKeys()) {
      expect(createAdapter(key, "ins-1")).not.toBeNull();
    }
    expect(createAdapter("carrier-pigeon", "ins-1")).toBeNull();
  });

  it("EDI and SFTP honestly report no capabilities until a real transport exists", async () => {
    for (const adapter of [new EdiAdapter("i1"), new SftpAdapter("i1")]) {
      expect(Object.values(adapter.capabilities).every((c) => c === false)).toBe(true);
      const r = await adapter.getClaimStatus();
      expect(r.supported).toBe(false);
      expect(r.reason).toMatch(/not configured/);
    }
  });

  it("ApiAdapter gates every operation behind declared capabilities", async () => {
    const adapter = new ApiAdapter("ins-1", { baseUrl: "https://api.partner.example" }, null);
    // No capabilities configured → every operation is explicitly unsupported.
    expect((await adapter.checkEligibility!({ claimId: "c1" })).supported).toBe(false);
    expect((await adapter.submitClaim!({ claimId: "c1" })).supported).toBe(false);
    expect((await adapter.getClaimStatus!("EXT")).supported).toBe(false);
    expect((await adapter.uploadDocument!({
      claimId: "c1",
      document: { fileId: "f1", filename: "bill.pdf", mimeType: "application/pdf" },
    })).supported).toBe(false);
    expect((await adapter.getSettlement!("EXT")).supported).toBe(false);
    expect((await adapter.createPreAuthorization!()).supported).toBe(false);
  });
});
