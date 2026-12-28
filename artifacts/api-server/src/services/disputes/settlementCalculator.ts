/** Decimal-safe monetary arithmetic. All amounts are handled as integer paise. */

export function toPaise(amount: string | number | null | undefined): number | null {
  if (amount == null || amount === "") return null;
  const n = typeof amount === "number" ? amount : Number(String(amount).replace(/[₹\s,]/g, ""));
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

export function fromPaise(paise: number): string {
  return (paise / 100).toFixed(2);
}

export interface SettlementItem {
  description: string;
  claimedAmount: string;
  approvedAmount: string;
  deductionReason?: string;
  quantity?: string | null;
}

export interface SettlementComputation {
  items: {
    description: string;
    quantity: string | null;
    claimedAmount: string;
    approvedAmount: string;
    difference: string;
    deductionReason: string | null;
  }[];
  totalClaimed: string;
  totalApproved: string;
  totalDeducted: string;
  totalDisputed: string;
  currency: string;
  /** Differences between line-item sums and the claim's aggregate amounts, if any. */
  unexplainedDifferences: { field: string; lineItems: string; aggregate: string | null }[];
}

export function computeSettlement(
  items: SettlementItem[],
  aggregate?: { claimedAmount?: string | null; offeredAmount?: string | null; currency?: string },
): SettlementComputation {
  let totalClaimed = 0;
  let totalApproved = 0;
  const rows = items.map((item) => {
    const claimed = toPaise(item.claimedAmount) ?? 0;
    const approved = toPaise(item.approvedAmount) ?? 0;
    totalClaimed += claimed;
    totalApproved += approved;
    return {
      description: item.description,
      quantity: item.quantity ?? null,
      claimedAmount: fromPaise(claimed),
      approvedAmount: fromPaise(approved),
      difference: fromPaise(claimed - approved),
      deductionReason: item.deductionReason ?? null,
    };
  });

  const totalDeducted = totalClaimed - totalApproved;
  const unexplainedDifferences: SettlementComputation["unexplainedDifferences"] = [];
  const aggClaimed = toPaise(aggregate?.claimedAmount);
  const aggOffered = toPaise(aggregate?.offeredAmount);
  if (aggClaimed != null && aggClaimed !== totalClaimed) {
    unexplainedDifferences.push({ field: "claimedAmount", lineItems: fromPaise(totalClaimed), aggregate: fromPaise(aggClaimed) });
  }
  if (aggOffered != null && aggOffered !== totalApproved) {
    unexplainedDifferences.push({ field: "offeredAmount", lineItems: fromPaise(totalApproved), aggregate: fromPaise(aggOffered) });
  }

  return {
    items: rows,
    totalClaimed: fromPaise(totalClaimed),
    totalApproved: fromPaise(totalApproved),
    totalDeducted: fromPaise(totalDeducted),
    totalDisputed: fromPaise(Math.max(0, totalDeducted)),
    currency: aggregate?.currency ?? "INR",
    unexplainedDifferences,
  };
}
