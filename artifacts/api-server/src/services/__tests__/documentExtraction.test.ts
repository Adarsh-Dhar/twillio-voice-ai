import { describe, expect, it } from "vitest";
import { extractDocument } from "../documents/documentExtractor";
import { classifyDocument } from "../documents/documentClassifier";

const enc = (s: string) => new TextEncoder().encode(s);

describe("classifyDocument", () => {
  it("classifies by filename", () => {
    expect(classifyDocument("health_policy_2024.pdf", "application/pdf")).toBe("policy");
    expect(classifyDocument("hospital_bill_jan.pdf", "application/pdf")).toBe("bill");
    expect(classifyDocument("discharge_summary.pdf", "application/pdf")).toBe("discharge_summary");
    expect(classifyDocument("scan001.pdf", "application/pdf")).toBe("other");
  });
});

describe("extractDocument", () => {
  it("extracts plain text files as a single page", async () => {
    const result = await extractDocument({
      filename: "notes.txt",
      mimeType: "text/plain",
      data: enc("Claim number CLM-1\nAmount Rs 1000"),
    });
    expect(result.status).toBe("completed");
    expect(result.totalPages).toBe(1);
    expect(result.pages[0]).toMatchObject({ pageNumber: 1, method: "plain_text" });
    expect(result.pages[0].text).toContain("CLM-1");
  });

  it("extracts CSV as plain text", async () => {
    const result = await extractDocument({
      filename: "items.csv",
      mimeType: "text/csv",
      data: enc("item,amount\nbandage,100"),
    });
    expect(result.status).toBe("completed");
    expect(result.pages[0].method).toBe("plain_text");
  });

  it("returns failed for unsupported types", async () => {
    const result = await extractDocument({
      filename: "archive.zip",
      mimeType: "application/zip",
      data: enc("PK"),
    });
    expect(result.status).toBe("failed");
    expect(result.pages).toHaveLength(0);
  });

  it("marks corrupt PDFs as failed rather than throwing", async () => {
    const result = await extractDocument({
      filename: "broken.pdf",
      mimeType: "application/pdf",
      data: enc("not a pdf"),
    });
    expect(result.status).toBe("failed");
    expect(result.error).toBeTruthy();
  });
});
