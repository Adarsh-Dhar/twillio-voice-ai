import { describe, expect, it } from "vitest";
import { normalizeText, verifyQuotation } from "../documents/sourceVerifier";
import type { ExtractedPage } from "../documents/documentExtractor";

const page = (pageNumber: number, text: string, method: ExtractedPage["method"] = "pdf_text"): ExtractedPage => ({
  pageNumber,
  text,
  method,
});

describe("normalizeText", () => {
  it("normalizes whitespace, unicode quotes and dashes", () => {
    expect(normalizeText("  Hello\n\tWorld  ")).toBe("hello world");
    expect(normalizeText("it’s a “test”–case")).toBe('it\'s a "test"-case');
  });
});

describe("verifyQuotation", () => {
  const pages = [
    page(1, "The quick brown fox jumps over the lazy dog.", "pdf_text"),
    page(2, "Sum insured is Rs 5,00,000 per annum.", "ocr"),
    page(3, "   ", "pdf_text"),
  ];

  it("finds an exact quote on the right page and reports the method", () => {
    const v = verifyQuotation("sum insured is rs 5,00,000 per annum.", pages);
    expect(v).toEqual({ found: true, pageNumber: 2, method: "ocr", exact: true });
  });

  it("matches across whitespace and punctuation differences", () => {
    const v = verifyQuotation("The quick   brown fox", pages);
    expect(v.found).toBe(true);
    expect(v.pageNumber).toBe(1);
  });

  it("does not fuzzy-match invented quotes", () => {
    const v = verifyQuotation("sum insured is Rs 50,00,000 per annum", pages);
    expect(v.found).toBe(false);
    expect(v.pageNumber).toBeNull();
  });

  it("skips empty pages", () => {
    const v = verifyQuotation("", pages);
    expect(v.found).toBe(false);
  });

  it("returns not found for empty page sets", () => {
    expect(verifyQuotation("anything", []).found).toBe(false);
  });
});
