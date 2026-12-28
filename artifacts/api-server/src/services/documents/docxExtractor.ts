import mammoth from "mammoth";
import type { ExtractedPage } from "./documentExtractor";

/** DOCX via mammoth. Form-feed characters become page boundaries; otherwise one page. */
export async function extractDocx(data: Uint8Array): Promise<ExtractedPage[]> {
  const { value } = await mammoth.extractRawText({ buffer: Buffer.from(data) });
  const chunks = value.split("\f");
  if (chunks.length <= 1) {
    return [{ pageNumber: 1, text: value.trim(), method: "docx" }];
  }
  return chunks
    .map((text, i) => ({ pageNumber: i + 1, text: text.trim(), method: "docx" as const }))
    .filter((p) => p.text.length > 0 || chunks.length === 1);
}
