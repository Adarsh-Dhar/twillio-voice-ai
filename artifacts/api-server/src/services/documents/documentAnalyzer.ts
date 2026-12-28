import { createHash } from "crypto";
import { prisma } from "@workspace/db-prisma";
import { extractDocument, type DocumentExtraction } from "./documentExtractor";

export interface ProcessedDocument {
  fileId: string;
  filename: string;
  extraction: DocumentExtraction;
}

/** Extracts page-level text for a stored ContactFile and persists DocumentPage rows + file metadata. */
export async function processDocumentFile(file: {
  id: string;
  filename: string;
  mimeType: string;
  data: Uint8Array;
}): Promise<ProcessedDocument> {
  const fileHash = createHash("sha256").update(file.data).digest("hex");
  await prisma.contactFile.update({
    where: { id: file.id },
    data: { processingStatus: "processing", fileHash },
  });

  const extraction = await extractDocument({
    filename: file.filename,
    mimeType: file.mimeType,
    data: file.data,
  });

  await prisma.$transaction(async (tx) => {
    // Upsert by (fileId, pageNumber) so page IDs stay stable across re-analysis;
    // citations stored against DocumentPage.id keep working.
    for (const p of extraction.pages) {
      await tx.documentPage.upsert({
        where: { fileId_pageNumber: { fileId: file.id, pageNumber: p.pageNumber } },
        create: {
          fileId: file.id,
          pageNumber: p.pageNumber,
          textContent: p.text,
          extractionMethod: p.method,
          confidence: p.confidence ?? null,
        },
        update: {
          textContent: p.text,
          extractionMethod: p.method,
          confidence: p.confidence ?? null,
        },
      });
    }
    // Drop pages that no longer exist (document shrank between analyses).
    await tx.documentPage.deleteMany({
      where: { fileId: file.id, pageNumber: { gt: extraction.totalPages } },
    });
    await tx.contactFile.update({
      where: { id: file.id },
      data: {
        documentType: extraction.documentType,
        pageCount: extraction.totalPages,
        processingStatus: extraction.status === "failed" ? "failed" : extraction.status,
      },
    });
  });

  return { fileId: file.id, filename: file.filename, extraction };
}
