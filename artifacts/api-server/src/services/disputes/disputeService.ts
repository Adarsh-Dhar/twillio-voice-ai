import { prisma } from "@workspace/db-prisma";
import { computeSettlement, type SettlementItem, type SettlementComputation } from "./settlementCalculator";

export const DISPUTE_TYPES = ["rejection", "partial_settlement", "delay", "other"] as const;
export const DISPUTE_STATUSES = ["open", "analyzing", "appeal_drafted", "submitted", "resolved", "withdrawn"] as const;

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

export async function createDispute(claimId: string, input: {
  type: string;
  insurerReason?: string | null;
  claimedAmount?: string | null;
  offeredAmount?: string | null;
  currency?: string | null;
  deadlineAt?: string | Date | null;
  sourceDocumentId?: string | null;
  policyClauseId?: string | null;
}) {
  const type = DISPUTE_TYPES.includes(input.type as never) ? input.type : "other";
  const deadline = input.deadlineAt ? new Date(input.deadlineAt) : null;
  return prisma.claimDispute.create({
    data: {
      claimId,
      type,
      status: "open",
      insurerReason: input.insurerReason?.slice(0, 20000) ?? null,
      claimedAmount: input.claimedAmount ?? null,
      offeredAmount: input.offeredAmount ?? null,
      currency: input.currency ?? "INR",
      deadlineAt: deadline && !Number.isNaN(deadline.getTime()) ? deadline : null,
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
      lineItems: { orderBy: { createdAt: "asc" } },
      appeals: { orderBy: { version: "desc" } },
    },
  });
}

/** Replaces line items and stores the deterministic computation on the dispute. */
export async function saveSettlementLineItems(
  disputeId: string,
  claimId: string,
  items: SettlementItem[],
): Promise<SettlementComputation> {
  const claim = await prisma.claim.findUnique({ where: { id: claimId }, select: { claimAmount: true, settlementAmount: true } });
  const computation = computeSettlement(items, {
    claimedAmount: claim?.claimAmount ?? null,
    offeredAmount: claim?.settlementAmount ?? null,
  });

  await prisma.$transaction(async (tx) => {
    await tx.settlementLineItem.deleteMany({ where: { disputeId } });
    if (items.length > 0) {
      await tx.settlementLineItem.createMany({
        data: items.map((item) => ({
          disputeId,
          description: item.description,
          quantity: item.quantity ?? null,
          claimedAmount: item.claimedAmount,
          approvedAmount: item.approvedAmount,
          deductionReason: item.deductionReason ?? null,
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
  });
  return computation;
}
