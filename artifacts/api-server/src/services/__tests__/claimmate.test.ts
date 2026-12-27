import { describe, it, expect } from "vitest";
import { parseClaimAnalysis, claimFacts, buildClaimBlock } from "../claimmate";

describe("claimmate", () => {
  it("normalizes partial model output", () => {
    const a = parseClaimAnalysis('```json\n{"summary":"Water damage","missingDocuments":["Invoice",2],"offeredAmount":"$8,000"}\n```');
    expect(a.missingDocuments).toEqual(["Invoice"]);
    expect(a.appealDraft).toBeNull();
    expect(claimFacts(a).map((f) => f.key)).toEqual(["claim_summary", "claim_missing_documents", "claim_amount_offered"]);
  });
  it("adds call rules only when claim facts exist", () => {
    expect(buildClaimBlock("Asha", [])).toBe("");
    expect(buildClaimBlock("Asha", [{ category: "claim" }])).toContain("Never accept");
  });
});
