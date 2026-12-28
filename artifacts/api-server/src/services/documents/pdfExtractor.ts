import { getDocument, type PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCanvas } from "@napi-rs/canvas";
import type { ExtractedPage } from "./documentExtractor";
import { MAX_EXTRACT_PAGES } from "./documentExtractor";
import { createOcrWorker, recognizeImage, type OcrWorker } from "./imageOcr";

/** Pages with fewer meaningful characters than this are treated as scanned/image pages. */
const MIN_EMBEDDED_TEXT_CHARS = 40;

async function renderPageToPng(page: PDFPageProxy): Promise<Uint8Array> {
  const viewport = page.getViewport({ scale: 2 });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const context = canvas.getContext("2d");
  const renderTask = page.render({
    canvas: null,
    canvasContext: context as unknown as CanvasRenderingContext2D,
    viewport,
  });
  await renderTask.promise;
  return new Uint8Array(canvas.toBuffer("image/png"));
}

/**
 * Extracts text page by page. Pages whose embedded text layer is blank or
 * nearly empty (scanned pages) are rendered to PNG and passed through OCR.
 */
export async function extractPdf(data: Uint8Array): Promise<ExtractedPage[]> {
  const loadingTask = getDocument({
    data: new Uint8Array(data),
    useSystemFonts: true,
  });
  const pdf = await loadingTask.promise;
  let worker: OcrWorker | null = null;
  try {
    const pages: ExtractedPage[] = [];
    const count = Math.min(pdf.numPages, MAX_EXTRACT_PAGES);
    for (let i = 1; i <= count; i++) {
      const page = await pdf.getPage(i);
      try {
        const content = await page.getTextContent();
        const text = content.items
          .map((item) => ("str" in item ? item.str : ""))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();

        if (text.length >= MIN_EMBEDDED_TEXT_CHARS) {
          pages.push({ pageNumber: i, text, method: "pdf_text" });
          continue;
        }

        // Sparse or empty text layer — likely a scanned page. Try OCR.
        worker ??= await createOcrWorker();
        try {
          const png = await renderPageToPng(page);
          const result = await recognizeImage(worker, png);
          const ocrText = result.text.replace(/\s+/g, " ").trim();
          if (ocrText.length > text.length) {
            pages.push({
              pageNumber: i,
              text: ocrText,
              method: "ocr",
              confidence: result.confidence,
            });
          } else {
            pages.push({ pageNumber: i, text, method: "pdf_text" });
          }
        } catch {
          // OCR/render failed for this page — keep whatever embedded text exists.
          pages.push({ pageNumber: i, text, method: "pdf_text" });
        }
      } finally {
        page.cleanup();
      }
    }
    return pages;
  } finally {
    if (worker) await worker.terminate();
    await loadingTask.destroy();
  }
}
