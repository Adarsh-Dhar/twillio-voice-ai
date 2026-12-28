import type { SettlementItem } from "./settlementCalculator";

export interface RawSettlementItem {
  description?: unknown;
  claimedAmount?: unknown;
  approvedAmount?: unknown;
  deductionReason?: unknown;
  quantity?: unknown;
  sourceFileId?: unknown;
  sourcePage?: unknown;
  sourceQuote?: unknown;
}

export interface SettlementItemWithSource extends SettlementItem {
  sourceFileId?: string | null;
  sourcePage?: number | null;
  sourceQuote?: string | null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const amount = (v: unknown): string | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v.toFixed(2);
  const s = str(v);
  if (!s) return null;
  const n = Number(s.replace(/[₹\s,]/g, ""));
  return Number.isFinite(n) ? n.toFixed(2) : null;
};
const int = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
};

/**
 * Validates and normalizes settlement line items extracted by the model.
 * Source references are carried through as hints only — saveSettlementLineItems
 * re-validates them against the claim's documents before persisting.
 */
export function parseSettlementItems(raw: unknown): SettlementItemWithSource[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 100).flatMap((item) => {
    const r = item as RawSettlementItem;
    const description = str(r?.description);
    const claimedAmount = amount(r?.claimedAmount);
    const approvedAmount = amount(r?.approvedAmount);
    if (!description || claimedAmount == null || approvedAmount == null) return [];
    return [{
      description: description.slice(0, 500),
      claimedAmount,
      approvedAmount,
      deductionReason: str(r?.deductionReason)?.slice(0, 1000) ?? undefined,
      quantity: amount(r?.quantity),
      sourceFileId: str(r?.sourceFileId)?.slice(0, 100) ?? null,
      sourcePage: int(r?.sourcePage),
      sourceQuote: str(r?.sourceQuote)?.slice(0, 2000) ?? null,
    }];
  });
}
