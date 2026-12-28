/** Deterministic document classification by filename and MIME type. */

export const DOCUMENT_TYPES = [
  "policy",
  "bill",
  "discharge_summary",
  "claim_form",
  "insurer_letter",
  "medical_record",
  "other",
] as const;

export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export function classifyDocument(filename: string, _mimeType: string): DocumentType {
  const lower = filename.toLowerCase().replace(/[_\-]+/g, " ");
  if (/(^|[^a-z])policy/.test(lower) || /premium\s*schedule|insurance\s*policy/.test(lower)) return "policy";
  if (/\b(invoice|bill|receipt|charges?)\b/.test(lower)) return "bill";
  if (/discharge/.test(lower)) return "discharge_summary";
  if (/claim\s*form|claimform/.test(lower)) return "claim_form";
  if (/letter|correspondence|notice/.test(lower)) return "insurer_letter";
  if (/medical|prescription|report|record/.test(lower)) return "medical_record";
  return "other";
}
