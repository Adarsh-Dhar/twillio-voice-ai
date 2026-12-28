import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { ExtractedPage } from "./documentExtractor";
import { MAX_EXTRACT_PAGES } from "./documentExtractor";

/** Extracts the embedded text layer page by page. Scanned PDFs yield empty pages (needsOcr). */
export async function extractPdf(data: Uint8Array): Promise<ExtractedPage[]> {
  const loadingTask = getDocument({
    data: new Uint8Array(data),
    useSystemFonts: true,
  });
  const pdf = await loadingTask.promise;
  try {
    const pages: ExtractedPage[] = [];
    const count = Math.min(pdf.numPages, MAX_EXTRACT_PAGES);
    for (let i = 1; i <= count; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ("str" in item ? item.str : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      pages.push({ pageNumber: i, text, method: "pdf_text" });
      page.cleanup();
    }
    return pages;
  } finally {
    await loadingTask.destroy();
  }
}
