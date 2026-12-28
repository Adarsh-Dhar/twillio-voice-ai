import { prisma } from "@workspace/db-prisma";
import { classifyDeduction, type DeductionCategory } from "./deductionClassifier";
import { findBenchmarks, type BenchmarkMatch } from "./benchmarkRetriever";
import { recordClaimEvent } from "../events/claimEvents";
import { logger } from "../../lib/logger";

/**
 * Settlement valuation. All money math is done in integer cents — never
 * JavaScript floats. Produces a ValuationRun with per-item status and a
 * persisted SettlementDeduction trail.
 */

export type ItemStatus =
  | "fully_approved"
  | "partially_approved"
  | "fully_deducted"
  | "not_recognized"
  | "subject_to_policy_restriction"
  | "unexplained_difference";

export interface ValuedItem {
  expenseItemId: string | null;
  lineItemId: string | null;
  description: string;
  category: string | null;
  claimedCents: number;
  approvedCents: number;
  deductedCents: number;
  status: ItemStatus;
  deductionCategory: DeductionCategory | null;
  insurerReason: string | null;
  benchmarks: BenchmarkMatch[];
}

export interface ValuationResult {
  disputeId: string;
  currency: string;
  totals: { claimedCents: number; approvedCents: number; disputedCents: number };
  items: ValuedItem[];
  unexplainedCount: number;
}

function toCents(amount: unknown): number {
  const s = String(amount ?? "0").replace(/[,%\s]/g, "");
  const n = Number(s);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

function normalizeDesc(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function descOverlap(a: string, b: string): number {
  const ta = new Set(normalizeDesc(a).split(" ").filter((t) => t.length > 2));
  const tb = new Set(normalizeDesc(b).split(" ").filter((t) => t.length > 2));
  if (ta.size === 0 || tb.size === 0) return 0;
  let n = 0;
  for (const t of ta) if (tb.has(t)) n++;
  return n / Math.min(ta.size, tb.size);
}

function classifyItem(claimedCents: number, approvedCents: number, deductionCategory: DeductionCategory | null): ItemStatus {
  if (approvedCents >= claimedCents && claimedCents > 0) return "fully_approved";
  if (approvedCents === 0) return "fully_deducted";
  if (deductionCategory === "unexplained" || deductionCategory === null) return "unexplained_difference";
  if (["non_payable", "sub_limit", "room_rent_cap", "deductible", "co_payment"].includes(deductionCategory)) {
    return "subject_to_policy_restriction";
  }
  return "partially_approved";
}

export async function runValuation(opts: {
  claimId: string;
  disputeId?: string | null;
}): Promise<ValuationResult | null> {
  const dispute = opts.disputeId
    ? await prisma.claimDispute.findFirst({ where: { id: opts.disputeId, claimId: opts.claimId } })
    : await prisma.claimDispute.findFirst({ where: { claimId: opts.claimId }, orderBy: { createdAt: "desc" } });
  if (!dispute) return null;

  const [lineItems, expenseItems] = await Promise.all([
    prisma.settlementLineItem.findMany({ where: { disputeId: dispute.id, isCurrent: true } }),
    prisma.medicalExpenseItem.findMany({ where: { claimId: opts.claimId, OR: [{ disputeId: dispute.id }, { disputeId: null }] } }),
  ]);

  // Auto-extract expense items from bills if none exist yet.
  let items = expenseItems;
  if (items.length === 0) {
    const { extractExpenseItems } = await import("./expenseExtractor");
    await extractExpenseItems({ claimId: opts.claimId, disputeId: dispute.id });
    items = await prisma.medicalExpenseItem.findMany({ where: { claimId: opts.claimId, OR: [{ disputeId: dispute.id }, { disputeId: null }] } });
  }

  const valued: ValuedItem[] = [];
  const totals = { claimedCents: 0, approvedCents: 0, disputedCents: 0 };

  // Match each settlement line item to the best expense item.
  const usedExpenseIds = new Set<string>();
  for (const li of lineItems) {
    let best: (typeof items)[number] | null = null;
    let bestScore = 0;
    for (const ei of items) {
      if (usedExpenseIds.has(ei.id)) continue;
      const score = descOverlap(li.description, ei.description);
      if (score > bestScore) { bestScore = score; best = ei; }
    }
    if (best && bestScore >= 0.3) usedExpenseIds.add(best.id);

    const claimedCents = toCents(li.claimedAmount);
    const approvedCents = toCents(li.approvedAmount);
    const deductedCents = claimedCents - approvedCents;
    const deductionCategory = classifyDeduction(li.deductionReason);
    const status = classifyItem(claimedCents, approvedCents, deductionCategory);

    // Persist the deduction trail.
    await prisma.settlementDeduction.create({
      data: {
        disputeId: dispute.id,
        expenseItemId: best?.id ?? null,
        deductionCategory,
        claimedAmount: (claimedCents / 100).toFixed(2),
        approvedAmount: (approvedCents / 100).toFixed(2),
        deductedAmount: (Math.max(0, deductedCents) / 100).toFixed(2),
        insurerReason: li.deductionReason ?? null,
        sourceDocumentId: li.sourceFileId ?? best?.documentId ?? null,
        sourcePage: li.sourcePage ?? best?.sourcePage ?? null,
        verificationStatus: li.verificationStatus ?? "unverified",
      },
    }).catch((err) => logger.warn({ err: (err as Error).message }, "deduction persist failed"));

    // Benchmark lookup for categorized items with procedure codes.
    let benchmarks: BenchmarkMatch[] = [];
    const code = best?.procedureCode ?? null;
    if (code) {
      benchmarks = await findBenchmarks({ procedureCode: code }).catch(() => []);
    }

    valued.push({
      expenseItemId: best?.id ?? null,
      lineItemId: li.id,
      description: li.description,
      category: best?.normalizedCategory ?? null,
      claimedCents,
      approvedCents,
      deductedCents: Math.max(0, deductedCents),
      status,
      deductionCategory: deductedCents > 0 ? deductionCategory : null,
      insurerReason: li.deductionReason ?? null,
      benchmarks,
    });

    totals.claimedCents += claimedCents;
    totals.approvedCents += approvedCents;
  }

  totals.disputedCents = totals.claimedCents - totals.approvedCents;
  const unexplainedCount = valued.filter((v) => v.status === "unexplained_difference").length;

  const run = await prisma.valuationRun.create({
    data: {
      claimId: opts.claimId,
      disputeId: dispute.id,
      status: "completed",
      inputSnapshot: { lineItemCount: lineItems.length, expenseItemCount: items.length },
      result: {
        totals,
        unexplainedCount,
        items: valued.map((v) => ({ ...v, benchmarks: v.benchmarks.slice(0, 3) })),
      } as object,
    },
  });

  await recordClaimEvent({
    claimId: opts.claimId,
    type: "system",
    summary: `Settlement valuation: disputed ${(totals.disputedCents / 100).toFixed(2)} across ${valued.length} items (${unexplainedCount} unexplained)`,
    data: { source: "valuation", valuationRunId: run.id, disputeId: dispute.id },
  }).catch(() => {});

  return { disputeId: dispute.id, currency: dispute.currency, totals, items: valued, unexplainedCount };
}
