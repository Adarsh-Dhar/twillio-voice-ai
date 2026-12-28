import type { SettlementItem } from "./settlementCalculator";

export interface RawSettlementItem {
  description?: unknown;
  claimedAmount?: unknown;
  approvedAmount?: unknown;
  deductionReason?: unknown;
  quantity?: unknown;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const amount = (v: unknown): string | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v.toFixed(2);
  const s = str(v);
  if (!s) return null;
  const n = Number(s.replace(/[₹\s,]/g, ""));
  return Number.isFinite(n) ? n.toFixed(2) : null;
};

/** Validates and normalizes settlement line items extracted by the model. */
export function parseSettlementItems(raw: unknown): SettlementItem[] {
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
    }];
  });
}
