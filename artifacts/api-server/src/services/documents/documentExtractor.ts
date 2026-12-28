/** Common document extraction interface and dispatcher. */
import { extractPdf } from "./pdfExtractor";
import { extractDocx } from "./docxExtractor";
import { extractImageOcr } from "./imageOcr";
import { classifyDocument } from "./documentClassifier";

export interface ExtractedPage {
  pageNumber: number;
  text: string;
  method: "pdf_text" | "ocr" | "docx" | "plain_text";
  confidence?: number;
}

export interface DocumentExtraction {
  documentType: string;
  pages: ExtractedPage[];
  totalPages: number;
  /** Pages that produced no text and may need OCR. */
  needsOcr: boolean;
  status: "completed" | "partial" | "failed";
  error?: string;
}

export interface ExtractableFile {
  filename: string;
  mimeType: string;
  data: Uint8Array;
}

export const MAX_EXTRACT_PAGES = 40;
export const MAX_PAGE_CHARS = 20_000;
export const MAX_TOTAL_CHARS = 400_000;

const clampText = (text: string): string => text.slice(0, MAX_PAGE_CHARS);

export function finalizeExtraction(
  documentType: string,
  pages: ExtractedPage[],
  error?: string,
): DocumentExtraction {
  const limited = pages.slice(0, MAX_EXTRACT_PAGES);
  let total = 0;
  for (const p of limited) {
    p.text = clampText(p.text);
    total += p.text.length;
    if (total > MAX_TOTAL_CHARS) {
      p.text = p.text.slice(0, Math.max(0, p.text.length - (total - MAX_TOTAL_CHARS)));
      total = MAX_TOTAL_CHARS;
    }
  }
  const hasText = limited.some((p) => p.text.trim().length > 0);
  const needsOcr = !hasText;
  const status = error ? "failed" : needsOcr || limited.length === 0 ? "partial" : "completed";
  return { documentType, pages: limited, totalPages: pages.length, needsOcr, status, error };
}

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "image/tiff"]);

/** Dispatches to the right extractor by MIME type / extension. */
export async function extractDocument(file: ExtractableFile): Promise<DocumentExtraction> {
  const mime = file.mimeType.toLowerCase();
  const documentType = classifyDocument(file.filename, mime);
  try {
    if (mime === "application/pdf" || /\.pdf$/i.test(file.filename)) {
      return finalizeExtraction(documentType, await extractPdf(file.data));
    }
    if (mime === DOCX_MIME || /\.docx$/i.test(file.filename)) {
      return finalizeExtraction(documentType, await extractDocx(file.data));
    }
    if (mime.startsWith("text/") || /\.(txt|csv|md)$/i.test(file.filename)) {
      return finalizeExtraction(documentType, [
        { pageNumber: 1, text: Buffer.from(file.data).toString("utf8"), method: "plain_text" },
      ]);
    }
    if (IMAGE_MIMES.has(mime) || /\.(jpe?g|png|webp|tiff?)$/i.test(file.filename)) {
      return finalizeExtraction(documentType, await extractImageOcr(file.data, mime));
    }
    return finalizeExtraction(documentType, [], "Unsupported file type");
  } catch (err) {
    return finalizeExtraction(documentType, [], err instanceof Error ? err.message : "Extraction failed");
  }
}
