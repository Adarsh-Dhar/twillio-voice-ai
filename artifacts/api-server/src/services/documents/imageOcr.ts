import { createWorker, type Worker } from "tesseract.js";
import type { ExtractedPage } from "./documentExtractor";

const OCR_TIMEOUT_MS = 60_000;

export type OcrWorker = Worker;

/** Creates a reusable Tesseract worker. Caller must terminate it when done. */
export async function createOcrWorker(): Promise<OcrWorker> {
  return createWorker(process.env.OCR_LANGUAGES ?? "eng");
}

async function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out`)), OCR_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Runs OCR on a single image buffer using an existing worker. */
export async function recognizeImage(
  worker: OcrWorker,
  image: Uint8Array,
): Promise<{ text: string; confidence?: number }> {
  const result = await withTimeout(worker.recognize(Buffer.from(image)), "OCR");
  return {
    text: result.data.text ?? "",
    confidence:
      typeof result.data.confidence === "number" ? result.data.confidence / 100 : undefined,
  };
}

/** OCR for raster images via Tesseract.js. Requires network access for language data on first run. */
export async function extractImageOcr(data: Uint8Array, mimeType: string): Promise<ExtractedPage[]> {
  const worker = await createOcrWorker();
  try {
    const result = await recognizeImage(worker, data);
    void mimeType;
    return [
      {
        pageNumber: 1,
        text: result.text,
        method: "ocr",
        confidence: result.confidence,
      },
    ];
  } finally {
    await worker.terminate();
  }
}
