import { prisma } from "@workspace/db-prisma";
import { extractPolicyFields } from "./policyExtractor";
import type { FilePages } from "../documents/factExtractor";
import type { ExtractedPage } from "../documents/documentExtractor";

/** Index policy clauses from an uploaded policy document into PolicyClause rows. */
export async function indexPolicyDocument(policyId: string, fileId: string) {
  const file = await prisma.contactFile.findUnique({ where: { id: fileId } });
  if (!file) return { clauses: 0 };

  const pages = await prisma.documentPage.findMany({
    where: { fileId },
    orderBy: { pageNumber: "asc" },
  });
  const filePages: FilePages[] = [{
    fileId,
    filename: file.filename,
    pages: pages.map((p) => ({
      pageNumber: p.pageNumber,
      text: p.textContent,
      method: p.extractionMethod as ExtractedPage["method"],
      confidence: p.confidence ?? undefined,
    })),
  }];

  // Deterministic field extraction fills gaps on the policy record.
  const fields = extractPolicyFields(filePages);
  const updates: Record<string, unknown> = {};
  if (fields.policyNumber) updates.policyNumber = fields.policyNumber;
  if (fields.effectiveFrom) updates.effectiveFrom = new Date(fields.effectiveFrom);
  if (fields.effectiveTo) updates.effectiveTo = new Date(fields.effectiveTo);
  if (fields.sumInsured) updates.sumInsured = fields.sumInsured;
  if (fields.policyholderName) updates.policyholderName = fields.policyholderName;
  if (fields.coverageHints.length > 0) {
    const policy = await prisma.insurancePolicy.findUnique({ where: { id: policyId } });
    const prev = (policy?.coverageSummary ?? {}) as Record<string, unknown>;
    updates.coverageSummary = { ...prev, hints: fields.coverageHints };
  }
  if (Object.keys(updates).length > 0) {
    await prisma.insurancePolicy.update({ where: { id: policyId }, data: updates });
  }

  // Clause rows are produced by Gemini analysis today; this indexer stores the
  // deterministic per-page text so clause extraction can quote real pages.
  return { clauses: 0, fields };
}
