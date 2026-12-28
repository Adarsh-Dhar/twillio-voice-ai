import { prisma } from "@workspace/db-prisma";
import { callGeminiChat } from "../geminiText";
import { extractJsonObject } from "../../lib/extractJson";
import { verifyQuotation } from "../documents/sourceVerifier";
import { normalizeExpenseCategory, normalizeAmount } from "./expenseNormalizer";
import { mapProcedureCode } from "./procedureMapper";
import { logger } from "../../lib/logger";

const BATCH_SIZE = 8;

export interface ExtractedExpenseItem {
  description: string;
  quantity: number | null;
  unit: string | null;
  claimedAmount: number | null;
  serviceDate: string | null;
  procedureCodeHint: string | null;
  quote: string;
  page: number | null;
}

/**
 * Extract itemized expense candidates from a claim's bill documents using
 * Gemini, then normalize categories deterministically and persist as
 * MedicalExpenseItem rows. Quotes are verified against page text.
 */
export async function extractExpenseItems(opts: {
  claimId: string;
  disputeId?: string | null;
}): Promise<{ created: number; unverified: number }> {
  const claim = await prisma.claim.findUnique({
    where: { id: opts.claimId },
    include: { files: { select: { id: true, filename: true } } },
  });
  if (!claim) return { created: 0, unverified: 0 };

  const files = await prisma.contactFile.findMany({
    where: {
      id: { in: claim.files.map((f) => f.id) },
      OR: [{ documentType: { contains: "bill", mode: "insensitive" } }, { filename: { contains: "bill", mode: "insensitive" } }, { filename: { contains: "invoice", mode: "insensitive" } }],
    },
    take: 3,
  });
  const targetFiles = files.length > 0 ? files : claim.files.slice(0, 2);
  if (targetFiles.length === 0) return { created: 0, unverified: 0 };

  let created = 0;
  let unverified = 0;

  for (const file of targetFiles) {
    const pages = await prisma.documentPage.findMany({ where: { fileId: file.id }, orderBy: { pageNumber: "asc" } });
    const extractedPages = pages.map((p) => ({
      pageNumber: p.pageNumber,
      text: p.textContent,
      method: p.extractionMethod as "pdf_text" | "ocr" | "docx" | "plain_text",
      confidence: p.confidence ?? undefined,
    }));
    const nonEmpty = extractedPages.filter((p) => p.text.trim());
    if (nonEmpty.length === 0) continue;

    for (let i = 0; i < nonEmpty.length; i += BATCH_SIZE) {
      const batch = nonEmpty.slice(i, i + BATCH_SIZE);
      const doc = batch.map((p) => `PAGE ${p.pageNumber}:\n${p.text}`).join("\n\n");
      let items: ExtractedExpenseItem[] = [];
      try {
        const result = await callGeminiChat({
          purpose: "expense_extraction",
          jsonResponse: true,
          maxTokens: 8192,
          temperature: 0.1,
          messages: [
            { role: "system", content: "You extract itemized medical expenses from hospital bills. Return JSON only." },
            {
              role: "user",
              content:
                `FILE: ${file.filename}\n\n${doc}\n\n` +
                "Extract each billable line item. For each return:\n" +
                "- description: the charge description\n" +
                "- quantity: numeric quantity or null\n" +
                "- unit: unit of measure or null\n" +
                "- claimedAmount: numeric amount charged\n" +
                "- serviceDate: ISO date or null\n" +
                "- procedureCodeHint: any procedure/code printed, or null\n" +
                "- quote: EXACT supporting quotation copied verbatim\n" +
                "- page: page number\n" +
                "Never invent amounts or descriptions.\n" +
                'Respond with {"items": [...]}.',
            },
          ],
        });
        const raw = extractJsonObject(result.text) as { items?: unknown[] };
        if (Array.isArray(raw?.items)) {
          items = raw.items.slice(0, 100).map((it) => {
            const o = it as Record<string, unknown>;
            return {
              description: String(o.description ?? "").slice(0, 500),
              quantity: typeof o.quantity === "number" ? o.quantity : null,
              unit: typeof o.unit === "string" ? o.unit : null,
              claimedAmount: typeof o.claimedAmount === "number" ? o.claimedAmount : null,
              serviceDate: typeof o.serviceDate === "string" ? o.serviceDate : null,
              procedureCodeHint: typeof o.procedureCodeHint === "string" ? o.procedureCodeHint : null,
              quote: String(o.quote ?? ""),
              page: typeof o.page === "number" ? o.page : null,
            };
          }).filter((i) => i.description && i.quote);
        }
      } catch (err) {
        logger.warn({ err: (err as Error).message, fileId: file.id }, "expense extraction batch failed");
        continue;
      }

      for (const item of items) {
        const verification = verifyQuotation(item.quote, extractedPages);
        const status = verification.found ? "verified" : "unverified";
        if (!verification.found) unverified++;
        const amount = normalizeAmount(item.claimedAmount);
        if (!amount) continue;
        try {
          await prisma.medicalExpenseItem.create({
            data: {
              claimId: opts.claimId,
              disputeId: opts.disputeId ?? null,
              documentId: file.id,
              description: item.description,
              normalizedCategory: normalizeExpenseCategory(item.description),
              procedureCode: item.procedureCodeHint ?? mapProcedureCode(item.description),
              quantity: item.quantity,
              unit: item.unit,
              claimedAmount: amount,
              currency: "INR",
              serviceDate: item.serviceDate ? new Date(item.serviceDate) : null,
              sourcePage: verification.found ? verification.pageNumber : item.page,
              verificationStatus: status,
            },
          });
          created++;
        } catch { /* skip malformed rows */ }
      }
    }
  }
  return { created, unverified };
}
