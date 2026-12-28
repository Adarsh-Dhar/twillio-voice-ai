import { prisma, Prisma } from "@workspace/db-prisma";
import { computeSettlement, toPaise, type SettlementItem, type SettlementComputation } from "./settlementCalculator";
import { verifyQuotation } from "../documents/sourceVerifier";
import { logger } from "../../lib/logger";

export const DISPUTE_TYPES = ["rejection", "partial_settlement", "delay", "other"] as const;
export const DISPUTE_STATUSES = ["open", "analyzing", "appeal_drafted", "submitted", "resolved", "withdrawn"] as const;

export class DisputeValidationError extends Error {}

export async function listDisputes(claimId: string) {
  return prisma.claimDispute.findMany({
    where: { claimId },
    orderBy: { createdAt: "desc" },
    include: {
      policyClause: { select: { id: true, title: true, clauseText: true, verificationStatus: true } },
      _count: { select: { lineItems: true, appeals: true } },
    },
  });
}

/**
 * Creates a dispute after verifying every referenced record belongs to this
 * claim (or its linked policy) and the amounts/deadline are valid.
 */
export async function createDispute(claimId: string, ownerId: string, input: {
  type: string;
  insurerReason?: string | null;
  claimedAmount?: string | null;
  offeredAmount?: string | null;
  currency?: string | null;
  deadlineAt?: string | Date | null;
  sourceDocumentId?: string | null;
  policyClauseId?: string | null;
}, db: Prisma.TransactionClient | typeof prisma = prisma) {
  const claim = await db.claim.findFirst({
    where: { id: claimId, ownerId },
    select: { id: true, policyId: true },
  });
  if (!claim) throw new DisputeValidationError("Claim not found");

  for (const [field, raw] of [["claimedAmount", input.claimedAmount], ["offeredAmount", input.offeredAmount]] as const) {
    if (raw != null && raw !== "" && toPaise(raw) == null) {
      throw new DisputeValidationError(`${field} must be a valid amount`);
    }
  }
  let deadline: Date | null = null;
  if (input.deadlineAt) {
    deadline = new Date(input.deadlineAt);
    if (Number.isNaN(deadline.getTime())) throw new DisputeValidationError("deadlineAt must be a valid date");
  }

  if (input.sourceDocumentId) {
    const doc = await db.contactFile.findFirst({
      where: {
        id: input.sourceDocumentId,
        ownerId,
        OR: [{ claimId }, ...(claim.policyId ? [{ policyId: claim.policyId }] : [])],
      },
      select: { id: true },
    });
    if (!doc) throw new DisputeValidationError("Source document does not belong to this claim or its policy");
  }
  if (input.policyClauseId) {
    const clause = await db.policyClause.findFirst({
      where: { id: input.policyClauseId, policyId: claim.policyId ?? "__none__" },
      select: { id: true },
    });
    if (!clause) throw new DisputeValidationError("Policy clause does not belong to this claim's policy");
  }

  const type = DISPUTE_TYPES.includes(input.type as never) ? input.type : "other";
  return db.claimDispute.create({
    data: {
      claimId,
      type,
      status: "open",
      insurerReason: input.insurerReason?.slice(0, 20000) ?? null,
      claimedAmount: input.claimedAmount ?? null,
      offeredAmount: input.offeredAmount ?? null,
      currency: input.currency ?? "INR",
      deadlineAt: deadline,
      sourceDocumentId: input.sourceDocumentId ?? null,
      policyClauseId: input.policyClauseId ?? null,
    },
  });
}

export async function getDispute(claimId: string, disputeId: string) {
  return prisma.claimDispute.findFirst({
    where: { id: disputeId, claimId },
    include: {
      policyClause: true,
      sourceDocument: { select: { id: true, filename: true } },
      lineItems: { where: { isCurrent: true }, orderBy: { createdAt: "asc" } },
      appeals: { orderBy: { version: "desc" } },
    },
  });
}

/** All stored comparison versions for a dispute, newest first. */
export async function listSettlementVersions(disputeId: string) {
  const versions = await prisma.settlementLineItem.findMany({
    where: { disputeId },
    orderBy: [{ comparisonVersion: "desc" }, { createdAt: "asc" }],
    select: { comparisonVersion: true, isCurrent: true },
  });
  return [...new Set(versions.map((v) => v.comparisonVersion))];
}

export async function getSettlementVersion(disputeId: string, version: number) {
  return prisma.settlementLineItem.findMany({
    where: { disputeId, comparisonVersion: version },
    orderBy: { createdAt: "asc" },
  });
}

interface EnrichedItem extends SettlementItem {
  sourceFileId?: string | null;
  sourcePage?: number | null;
  sourceQuote?: string | null;
  verificationStatus?: string;
}

/**
 * Validates each item's source reference server-side: the file must belong to
 * the claim or its linked policy, and the quote is checked against extracted
 * page text. Client-supplied verification status is never trusted.
 */
async function verifyItemSources(
  claimId: string,
  ownerId: string,
  items: EnrichedItem[],
): Promise<EnrichedItem[]> {
  const claim = await prisma.claim.findUnique({ where: { id: claimId }, select: { policyId: true } });
  const fileCache = new Map<string, { pages: { pageNumber: number; text: string; method: string }[] } | null>();

  const out: EnrichedItem[] = [];
  for (const item of items) {
    const enriched: EnrichedItem = { ...item };
    const fileId = typeof item.sourceFileId === "string" && item.sourceFileId ? item.sourceFileId : null;
    const quote = typeof item.sourceQuote === "string" && item.sourceQuote.trim() ? item.sourceQuote.trim() : null;
    if (fileId) {
      let file = fileCache.get(fileId);
      if (file === undefined) {
        const doc = await prisma.contactFile.findFirst({
          where: {
            id: fileId,
            ownerId,
            OR: [{ claimId }, ...(claim?.policyId ? [{ policyId: claim.policyId }] : [])],
          },
          include: { pages: { orderBy: { pageNumber: "asc" } } },
        });
        file = doc
          ? { pages: doc.pages.map((p) => ({ pageNumber: p.pageNumber, text: p.textContent, method: p.extractionMethod })) }
          : null;
        fileCache.set(fileId, file);
      }
      if (!file) {
        // Source file does not belong to this claim/policy — drop the reference.
        enriched.sourceFileId = null;
        enriched.sourcePage = null;
        enriched.sourceQuote = null;
        out.push(enriched);
        continue;
      }
      enriched.sourceFileId = fileId;
      enriched.sourceQuote = quote?.slice(0, 2000) ?? null;
      if (quote) {
        const v = verifyQuotation(quote, file.pages.map((p) => ({
          pageNumber: p.pageNumber,
          text: p.text,
          method: p.method as never,
        })));
        if (v.found) {
          enriched.sourcePage = v.pageNumber;
          enriched.verificationStatus = v.method === "ocr" ? "ocr_matched" : "verified";
        } else {
          enriched.sourcePage = typeof item.sourcePage === "number" ? item.sourcePage : null;
          enriched.verificationStatus = "unverified";
        }
      } else {
        enriched.sourcePage = typeof item.sourcePage === "number" ? item.sourcePage : null;
        enriched.verificationStatus = "unverified";
      }
    } else {
      enriched.sourceFileId = null;
      enriched.sourcePage = null;
      enriched.sourceQuote = null;
      enriched.verificationStatus = "unverified";
    }
    out.push(enriched);
  }
  return out;
}

/**
 * Saves a new settlement comparison as the next version. Previous versions are
 * retained (isCurrent=false) so earlier comparisons remain accessible.
 */
export async function saveSettlementLineItems(
  disputeId: string,
  claimId: string,
  items: SettlementItem[],
): Promise<SettlementComputation> {
  const dispute = await prisma.claimDispute.findFirst({
    where: { id: disputeId, claimId },
    select: { id: true, claim: { select: { ownerId: true, claimAmount: true, settlementAmount: true } } },
  });
  if (!dispute) throw new DisputeValidationError("Dispute not found");

  const computation = computeSettlement(items, {
    claimedAmount: dispute.claim.claimAmount,
    offeredAmount: dispute.claim.settlementAmount,
  });

  const verified = await verifyItemSources(claimId, dispute.claim.ownerId, items as EnrichedItem[]);

  await prisma.$transaction(
    async (tx) => {
      // Lock the parent dispute so concurrent saves serialize on the version
      // calculation. (Multiple line items legitimately share a version, so the
      // dispute row — not SettlementLineItem — is the synchronization point.)
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id"
        FROM "ClaimDispute"
        WHERE
          "id" = ${disputeId}
          AND "claimId" = ${claimId}
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new DisputeValidationError("Dispute not found");
      }

      const previous = await tx.settlementLineItem.aggregate({
      where: { disputeId },
      _max: { comparisonVersion: true },
    });
    const nextVersion = (previous._max.comparisonVersion ?? 0) + 1;

    await tx.settlementLineItem.updateMany({
      where: { disputeId, isCurrent: true },
      data: { isCurrent: false },
    });

    if (verified.length > 0) {
      await tx.settlementLineItem.createMany({
        data: verified.map((item) => ({
          disputeId,
          description: item.description,
          quantity: item.quantity ?? null,
          claimedAmount: item.claimedAmount,
          approvedAmount: item.approvedAmount,
          deductionReason: item.deductionReason ?? null,
          sourceFileId: item.sourceFileId ?? null,
          sourcePage: item.sourcePage ?? null,
          sourceQuote: item.sourceQuote ?? null,
          verificationStatus:
            item.verificationStatus === "verified" || item.verificationStatus === "ocr_matched"
              ? item.verificationStatus
              : "unverified",
          comparisonVersion: nextVersion,
          isCurrent: true,
        })),
      });
    }

    await tx.claimDispute.update({
      where: { id: disputeId },
      data: {
        claimedAmount: computation.totalClaimed,
        offeredAmount: computation.totalApproved,
        disputedAmount: computation.totalDisputed,
        currency: computation.currency,
      },
    });
    },
    {
      timeout: 30_000,
      maxWait: 10_000,
    }
  );

  // Log reconciliation gaps instead of silently altering claim-level totals.
  if (computation.unexplainedDifferences.length > 0) {
    logger.info({ disputeId, diffs: computation.unexplainedDifferences }, "settlement line items do not reconcile with claim aggregates");
  }
  return computation;
}
