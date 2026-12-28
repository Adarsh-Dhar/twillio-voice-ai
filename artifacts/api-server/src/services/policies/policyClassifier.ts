/**
 * Deterministic policy/document classification. No LLM call — keyword and
 * structural signals only, so classification is cheap and reproducible.
 */

export type PolicyDocumentKind =
  | "policy_document"   // full policy wording / contract
  | "endorsement"       // amendment / endorsement / addendum
  | "renewal_notice"
  | "schedule"          // policy schedule / summary of cover
  | "claim_form"
  | "certificate"
  | "unknown";

export interface PolicyClassification {
  policyType: string | null; // health | life | motor | home | travel | other
  documentKind: PolicyDocumentKind;
  jurisdiction: string | null;
  signals: string[];
}

const TYPE_KEYWORDS: Record<string, string[]> = {
  health: ["hospital", "hospitalization", "medical", "surgery", "health", "disease", "dental", "maternity", "ayush"],
  life: ["life assured", "nominee", "sum assured", "premium paying term", "maturity benefit"],
  motor: ["vehicle", "motor", "own damage", "third party", "registration number", "chassis"],
  home: ["home", "building", "contents", "household", "fire and allied", "burglary"],
  travel: ["travel", "trip", "baggage", "passport", "overseas medical"],
};

const KIND_KEYWORDS: Record<PolicyDocumentKind, string[]> = {
  policy_document: ["policy document", "policy wording", "terms and conditions", "contract of insurance", "general conditions"],
  endorsement: ["endorsement", "amendment", "addendum", "endorsement no", "special condition"],
  renewal_notice: ["renewal", "renewed policy", "policy renewal", "continuity"],
  schedule: ["policy schedule", "schedule of insurance", "summary of cover", "coverage schedule"],
  claim_form: ["claim form", "claim intimation", "claim notification"],
  certificate: ["insurance certificate", "certificate of insurance", "policy certificate"],
  unknown: [],
};

const JURISDICTION_KEYWORDS: Record<string, string[]> = {
  IN: ["india", "irdai", "insurance regulatory and development authority"],
  GB: ["uk", "united kingdom", "fca", "prudential regulation authority"],
  US: ["united states", "state insurance department", "naic"],
  AE: ["uae", "emirates", "cbu", "central bank of the uae"],
  SG: ["singapore", "mas ", "monetary authority of singapore"],
};

function countHits(text: string, keywords: string[]): number {
  return keywords.reduce((n, k) => n + (text.includes(k) ? 1 : 0), 0);
}

export function classifyPolicyDocument(pages: { textContent: string }[]): PolicyClassification {
  const text = pages.map((p) => p.textContent).join("\n").toLowerCase();
  const signals: string[] = [];

  let bestType: string | null = null;
  let bestScore = 0;
  for (const [type, keywords] of Object.entries(TYPE_KEYWORDS)) {
    const score = countHits(text, keywords);
    if (score > bestScore) { bestScore = score; bestType = type; }
  }
  if (bestType) signals.push(`type:${bestType}(${bestScore})`);

  let bestKind: PolicyDocumentKind = "unknown";
  let bestKindScore = 0;
  for (const [kind, keywords] of Object.entries(KIND_KEYWORDS) as [PolicyDocumentKind, string[]][]) {
    const score = countHits(text, keywords);
    if (score > bestKindScore) { bestKindScore = score; bestKind = kind; }
  }
  if (bestKind !== "unknown") signals.push(`kind:${bestKind}`);
  if (bestKindScore === 0) bestKind = "policy_document"; // a policy PDF with no markers is still the base document

  let jurisdiction: string | null = null;
  for (const [code, keywords] of Object.entries(JURISDICTION_KEYWORDS)) {
    if (countHits(text, keywords) > 0) { jurisdiction = code; signals.push(`jurisdiction:${code}`); break; }
  }

  return { policyType: bestType, documentKind: bestKind, jurisdiction, signals };
}
