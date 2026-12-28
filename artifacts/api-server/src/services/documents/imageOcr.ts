import { createWorker } from "tesseract.js";
import type { ExtractedPage } from "./documentExtractor";

const OCR_TIMEOUT_MS = 60_000;

/** OCR for raster images via Tesseract.js. Requires network access for language data on first run. */
export async function extractImageOcr(data: Uint8Array, mimeType: string): Promise<ExtractedPage[]> {
  const worker = await createWorker("eng");
  try {
    const result = await Promise.race([
      worker.recognize(Buffer.from(data)),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("OCR timed out")), OCR_TIMEOUT_MS),
      ),
    ]);
    void mimeType;
    return [
      {
        pageNumber: 1,
        text: result.data.text ?? "",
        method: "ocr",
        confidence: typeof result.data.confidence === "number" ? result.data.confidence / 100 : undefined,
      },
    ];
  } finally {
    await worker.terminate();
  }
}
