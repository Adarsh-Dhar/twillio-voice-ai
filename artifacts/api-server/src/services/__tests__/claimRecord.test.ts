import { describe, expect, it } from "vitest";
import { parseCallUpdate } from "../claimRecord";

describe("parseCallUpdate", () => {
  it("keeps only stated values", () => {
    expect(parseCallUpdate('{"summary":"ok","status":"under_review","reference":null,"missingDocuments":["bill",2]}'))
      .toEqual({ summary: "ok", status: "under_review", missingDocuments: ["bill"] });
  });
});
