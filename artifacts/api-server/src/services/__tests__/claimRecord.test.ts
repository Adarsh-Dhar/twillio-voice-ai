import { describe, expect, it } from "vitest";
import { parseCallUpdate } from "../claimRecord";

describe("parseCallUpdate", () => {
  it("keeps only stated values", () => {
    expect(parseCallUpdate('{"summary":"ok","status":"under_review","reference":null,"missingDocuments":["bill",2]}'))
      .toEqual({ summary: "ok", status: "under_review", missingDocuments: ["bill"], actions: [] });
  });

  it("parses structured actions with responsible parties", () => {
    const update = parseCallUpdate(JSON.stringify({
      summary: "ok",
      actions: [
        { title: "Submit medical report", category: "document_submission", responsiblePartyRole: "policyholder", responsiblePartyName: null, dueAt: "2027-01-05", sourceQuote: "Please upload the report" },
        { title: "Bad role", category: "bogus", responsiblePartyRole: "martian", dueAt: "not-a-date", sourceQuote: null },
        { title: "", category: "other" },
      ],
    }));
    expect(update.actions).toHaveLength(2);
    expect(update.actions[0]).toMatchObject({
      title: "Submit medical report",
      category: "document_submission",
      responsiblePartyRole: "policyholder",
      dueAt: "2027-01-05",
      sourceQuote: "Please upload the report",
    });
    expect(update.actions[1]).toMatchObject({ title: "Bad role", category: "other", responsiblePartyRole: null, dueAt: null });
  });
});
