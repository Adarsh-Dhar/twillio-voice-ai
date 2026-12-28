/** Normalize insurer-specific payloads into ClaimMate's canonical shapes. */

export interface NormalizedClaimStatus {
  externalClaimId: string;
  status: string; // mapped to ClaimMate-ish status
  rawStatus: string;
  settlementAmount: string | null;
  currency: string | null;
}

const STATUS_MAP: Record<string, string> = {
  submitted: "submitted",
  received: "submitted",
  intimation: "submitted",
  under_review: "under_review",
  "under review": "under_review",
  assessment: "under_review",
  approved: "approved",
  // "settled" is insurer-specific — it does NOT reliably mean payment
  // completed, so it stays unknown unless an adapter documents otherwise.
  settled: "unknown",
  paid: "paid",
  payment_completed: "paid",
  partially_approved: "partially_approved",
  rejected: "rejected",
  declined: "rejected",
  query_raised: "additional_info",
  "additional information": "additional_info",
  pending_documents: "additional_info",
};

export function mapExternalStatus(raw: string | null | undefined): string {
  if (!raw) return "unknown";
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return STATUS_MAP[key] ?? STATUS_MAP[raw.trim().toLowerCase()] ?? "unknown";
}

export function mapClaimPayload(raw: Record<string, unknown>): NormalizedClaimStatus {
  return {
    externalClaimId: String(raw.claimId ?? raw.claim_id ?? raw.reference ?? ""),
    status: mapExternalStatus(String(raw.status ?? raw.claimStatus ?? "")),
    rawStatus: String(raw.status ?? raw.claimStatus ?? ""),
    settlementAmount: raw.settlementAmount != null ? String(raw.settlementAmount) : raw.amount != null ? String(raw.amount) : null,
    currency: typeof raw.currency === "string" ? raw.currency : null,
  };
}
