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
    await tx.documentPage.deleteMany({ where: { fileId: file.id } });
    if (extraction.pages.length > 0) {
      await tx.documentPage.createMany({
        data: extraction.pages.map((p) => ({
          fileId: file.id,
          pageNumber: p.pageNumber,
          textContent: p.text,
          extractionMethod: p.method,
          confidence: p.confidence ?? null,
        })),
      });
    }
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
