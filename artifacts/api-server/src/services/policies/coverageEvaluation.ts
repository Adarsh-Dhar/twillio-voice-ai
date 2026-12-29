import Decimal from "decimal.js";
import { prisma } from "@workspace/db-prisma";
import { normalizeText } from "../documents/sourceVerifier";
import { versionForDate } from "./policyVersioning";

/**
 * Deterministic coverage evaluation. Gemini extracts rules; THIS module decides
 * whether they apply to a claim — no model judgement on entitlement.
 */

export interface RuleEvaluation {
  ruleId: string;
  ruleType: string;
  outcome: string;
  result: "matched" | "not_matched" | "requires_review" | "excluded_hit" | "limit_applies";
  detail: string;
  verificationStatus: string;
}

export interface CoverageEvaluationResult {
  assessment: "covered" | "potentially_covered" | "excluded" | "requires_review" | "unknown";
  confidence: number;
  rulesEvaluated: RuleEvaluation[];
  explanation: string;
  sources: { documentId: string | null; page: number | null; clause: string | null; quote: string | null }[];
}

const STOPWORDS = new Set(["the", "and", "for", "with", "any", "all", "are", "was", "were", "this", "that", "from", "under", "policy", "claim", "shall", "will"]);

function keywords(text: string | null | undefined): Set<string> {
  return new Set(
    normalizeText(text ?? "")
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length > 2 && !STOPWORDS.has(t)),
  );
}

function overlap(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const t of a) if (b.has(t)) n++;
  return n;
}

interface ClaimFactView {
  key: string;
  value: string;
  verified: boolean;
  fileId: string | null;
  sourcePage: number | null;
  sourceQuote: string | null;
  currency: string | null;
}

function claimFactText(facts: ClaimFactView[]): string {
  return facts.map((f) => `${f.key} ${f.value}`).join(" ");
}

const CANONICAL_TOTAL_FACT_KEYS = ["claim_total", "hospital_bill_total"] as const;
const CANONICAL_DECIMAL = /^-?\d+(?:\.\d+)?$/;
const ISO_CURRENCIES = new Set(
  typeof (Intl as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf === "function"
    ? (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("currency")
    : [],
);

function decimalFromString(value: string): Decimal | null {
  const normalized = value.trim();
  if (!CANONICAL_DECIMAL.test(normalized)) return null;
  try {
    const amount = new Decimal(normalized);
    return amount.isFinite() ? amount : null;
  } catch {
    return null;
  }
}

function toDecimal(v: unknown): Decimal | null {
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return null;
    try {
      return new Decimal(v);
    } catch {
      return null;
    }
  }
  if (typeof v === "string") return decimalFromString(v);
  if (v !== null && typeof v === "object") {
    const toString = (v as { toString?: unknown }).toString;
    if (typeof toString === "function") {
      try {
        return decimalFromString(toString.call(v));
      } catch {
        return null;
      }
    }
  }
  return null;
}

function normalizeCurrency(currency: string | null | undefined): string | null {
  const normalized = currency?.trim().toUpperCase();
  return normalized && ISO_CURRENCIES.has(normalized) ? normalized : null;
}

const FACT_KEY_ALIASES: Record<string, string> = {
  hospital_bill_total: "hospital_bill_total",
  bill_total: "hospital_bill_total",
  total_bill: "hospital_bill_total",
  total_bill_amount: "hospital_bill_total",
  hospital_bill_amount: "hospital_bill_total",
  claim_total: "claim_total",
  claim_amount: "claim_total",
  claimed_amount: "claim_total",
  total_claim_amount: "claim_total",
  claim_value: "claim_total",
};

function normalizeFactKey(key: string): string {
  const normalized = key.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return FACT_KEY_ALIASES[normalized] ?? normalized;
}

function toNumber(v: unknown): number | null {
  const amount = toDecimal(v);
  if (amount == null || !amount.isInteger() || amount.abs().gt(Number.MAX_SAFE_INTEGER)) return null;
  return amount.toNumber();
}

interface MonetaryFact {
  key: string;
  amount: Decimal;
  currency: string | null;
}

type MonetarySelection =
  | { status: "found"; fact: MonetaryFact }
  | { status: "missing" | "ambiguous" };

function monetaryFact(f: ClaimFactView): MonetaryFact | null {
  const amount = toDecimal(f.value);
  if (amount == null) return null;
  return { key: normalizeFactKey(f.key), amount, currency: normalizeCurrency(f.currency) };
}

function verifiedMonetaryFact(facts: ClaimFactView[], factKey: string): MonetarySelection {
  const wantedKey = normalizeFactKey(factKey);
  const candidates = facts.filter(
    (f) => f.verified && normalizeFactKey(f.key) === wantedKey && hasUsableSource(f),
  );
  if (candidates.length === 0) return { status: "missing" };

  const parsed = candidates
    .map((f) => ({ fact: f, monetary: monetaryFact(f) }))
    .filter((entry): entry is { fact: ClaimFactView; monetary: MonetaryFact } => entry.monetary != null);
  if (parsed.length === 0) return { status: "ambiguous" };

  const signatures = new Set(
    parsed.map((entry) => `${entry.monetary.amount.toString()}|${entry.monetary.currency ?? ""}`),
  );
  if (signatures.size > 1) return { status: "ambiguous" };
  return { status: "found", fact: parsed[0].monetary };
}

function verifiedTotalAmount(facts: ClaimFactView[]): MonetarySelection {
  for (const key of CANONICAL_TOTAL_FACT_KEYS) {
    const selected = verifiedMonetaryFact(facts, key);
    if (selected.status !== "missing") return selected;
  }
  return { status: "missing" };
}

function linkedAmountFactKey(rule: { condition?: unknown }): string | null {
  if (rule.condition === null || typeof rule.condition !== "object" || Array.isArray(rule.condition)) return null;
  const condition = rule.condition as Record<string, unknown>;
  const keys = [
    "amountFactKey",
    "factKey",
    "componentFactKey",
    "applicableFactKey",
    "monetaryFactKey",
    "amountBasis",
    "amountFact",
  ];
  for (const key of keys) {
    const value = condition[key];
    if (typeof value === "string" && value.trim()) return normalizeFactKey(value);
  }
  const amount = condition.amount;
  if (amount !== null && typeof amount === "object" && !Array.isArray(amount)) {
    const nested = amount as Record<string, unknown>;
    for (const key of ["factKey", "amountFactKey", "componentFactKey"]) {
      const value = nested[key];
      if (typeof value === "string" && value.trim()) return normalizeFactKey(value);
    }
  }
  return null;
}

/** Find a date-ish fact value (admission/discharge/service date). */
function findClaimDate(facts: ClaimFactView[]): Date | null {
  const dateKeys = /admission|discharge|treatment|service|hospitali[sz]/i;
  for (const f of facts) {
    if (!f.verified || !dateKeys.test(f.key)) continue;
    const d = new Date(f.value);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return null;
}

function hasUsableSource(f: ClaimFactView): boolean {
  return !!f.fileId && f.sourcePage != null && !!f.sourceQuote?.trim();
}

function daysBetween(a: Date, b: Date): number {
  return Math.floor((b.getTime() - a.getTime()) / 86_400_000);
}

function sourceOf(rule: { sourceReferences: unknown; clause?: { sourceFileId?: string | null; pageNumber?: number | null; clauseNumber?: string | null } | null }): CoverageEvaluationResult["sources"][number] {
  const refs = Array.isArray(rule.sourceReferences) ? (rule.sourceReferences as Record<string, unknown>[]) : [];
  const first = refs[0] ?? {};
  return {
    documentId: (first.documentId as string) ?? rule.clause?.sourceFileId ?? null,
    page: (first.page as number) ?? rule.clause?.pageNumber ?? null,
    clause: (first.clause as string) ?? rule.clause?.clauseNumber ?? null,
    quote: (first.quote as string)?.slice(0, 500) ?? null,
  };
}

/**
 * Evaluate a claim against a policy version's coverage rules.
 * Pure/deterministic: rule matching is keyword overlap, waiting periods are
 * date arithmetic, amounts are numeric comparison.
 */
export async function evaluateClaimCoverage(opts: {
  claimId: string;
  versionId?: string;
  at?: Date;
}): Promise<CoverageEvaluationResult | null> {
  const claim = await prisma.claim.findUnique({
    where: { id: opts.claimId },
    include: {
      policy: true,
      extractedFacts: {
        select: {
          factKey: true,
          normalizedValue: true,
          value: true,
          verificationStatus: true,
          fileId: true,
          sourcePage: true,
          sourceQuote: true,
          currency: true,
        },
      },
    },
  });
  if (!claim?.policyId) return null;

  const at = opts.at ?? new Date();
  const version = opts.versionId
    ? await prisma.policyVersion.findUnique({ where: { id: opts.versionId } })
    : await versionForDate(claim.policyId, at);
  if (!version) return null;

  const rules = await prisma.coverageRule.findMany({
    where: { policyVersionId: version.id },
    include: { clause: { select: { sourceFileId: true, pageNumber: true, clauseNumber: true } } },
  });
  if (rules.length === 0) {
    return {
      assessment: "unknown",
      confidence: 0,
      rulesEvaluated: [],
      explanation: "No structured coverage rules have been extracted for this policy version yet. Run policy analysis first.",
      sources: [],
    };
  }

  const facts: ClaimFactView[] = claim.extractedFacts.map((f) => ({
    key: f.factKey,
    value: f.normalizedValue ?? (typeof f.value === "string" ? f.value : JSON.stringify(f.value) ?? ""),
    verified: f.verificationStatus === "verified",
    fileId: f.fileId,
    sourcePage: f.sourcePage,
    sourceQuote: f.sourceQuote,
    currency: f.currency,
  }));
  const verifiedFacts = facts.filter((f) => f.verified);
  const factText = claimFactText(verifiedFacts);
  const factKeywords = keywords(factText);
  const claimDate = findClaimDate(verifiedFacts);
  const policyStart = claim.policy?.effectiveFrom ?? version.effectiveFrom ?? null;

  const evaluations: RuleEvaluation[] = [];
  const sources: CoverageEvaluationResult["sources"] = [];
  let excludedHits = 0;
  let matchedCoverage = 0;
  let needsReview = 0;

  for (const rule of rules) {
    const ruleSource = sourceOf(rule);
    if (rule.verificationStatus !== "verified") {
      const status = rule.verificationStatus || "unverified";
      const detail = status === "ocr_matched"
        ? "OCR-matched policy provision — the original policy provision needs human verification before it can determine coverage."
        : `Policy provision verification status is ${status}; the original policy provision needs verification before it can determine coverage.`;
      evaluations.push({
        ruleId: rule.id,
        ruleType: rule.ruleType,
        outcome: rule.outcome,
        result: "requires_review",
        detail,
        verificationStatus: status,
      });
      needsReview++;
      if (ruleSource.quote) sources.push(ruleSource);
      continue;
    }

    const ruleText = `${rule.applicability ?? ""} ${rule.ruleType} ${JSON.stringify(rule.condition ?? "")}`;
    const ruleKeywords = keywords(ruleText);
    const score = overlap(ruleKeywords, factKeywords);
    const hasSubstance = ruleKeywords.size >= 2;
    const matched = hasSubstance && score >= Math.min(2, ruleKeywords.size);

    let result: RuleEvaluation["result"] = "not_matched";
    let detail = "";

    switch (rule.ruleType) {
      case "exclusion":
        if (matched && rule.outcome === "excluded") {
          result = "excluded_hit";
          excludedHits++;
          detail = "Claim facts match this exclusion's subject matter.";
        } else {
          detail = "No matching claim facts for this exclusion.";
        }
        break;

      case "coverage":
        if (matched) {
          result = "matched";
          matchedCoverage++;
          detail = "Claim facts match this coverage provision.";
        } else {
          detail = "No matching claim facts.";
        }
        break;

      case "waiting_period": {
        const cond = (rule.condition ?? {}) as Record<string, unknown>;
        const days = toNumber(cond.waitingPeriodDays ?? cond.minDays ?? cond.periodDays);
        if (days != null && claimDate && policyStart) {
          const waited = daysBetween(policyStart, claimDate);
          const appliesTo = typeof cond.appliesTo === "string" ? cond.appliesTo.toLowerCase() : "";
          const preExisting = /pre.?existing|ped/i.test(appliesTo) || /pre.?existing/i.test(rule.applicability ?? "");
          if (waited < days) {
            result = preExisting ? "requires_review" : "not_matched";
            detail = `Only ${waited} days elapsed since policy start; rule requires ${days} days${preExisting ? " (pre-existing condition — needs human review)" : ""}.`;
            if (preExisting) needsReview++;
          } else {
            result = "matched";
            matchedCoverage++;
            detail = `Waiting period satisfied: ${waited} days elapsed, ${days} required.`;
          }
        } else {
          result = "requires_review";
          needsReview++;
          detail = "Waiting-period rule found but claim/policy dates or the required period could not be determined deterministically.";
        }
        break;
      }

      case "deductible":
      case "co_payment":
      case "sub_limit": {
        const amount = toDecimal(rule.amountLimit);
        const pct = toDecimal(rule.percentageLimit);

        if (amount == null && pct == null) {
          result = "requires_review";
          needsReview++;
          detail = "Limit rule exists but its numeric limit value is missing.";
          break;
        }

        const linkedFactKey = linkedAmountFactKey(rule);
        let selection: MonetarySelection;
        let selectionLabel: string;
        if (linkedFactKey) {
          selection = verifiedMonetaryFact(verifiedFacts, linkedFactKey);
          selectionLabel = `linked monetary fact "${linkedFactKey}"`;
        } else if (rule.ruleType === "sub_limit") {
          result = "requires_review";
          needsReview++;
          detail = "Sub-limit requires an explicit amountFactKey link to a verified component amount; the claim total cannot be substituted.";
          break;
        } else {
          selection = verifiedTotalAmount(verifiedFacts);
          selectionLabel = "canonical claim total";
        }

        if (selection.status !== "found") {
          result = "requires_review";
          needsReview++;
          detail = selection.status === "ambiguous"
            ? `Multiple verified sourced ${selectionLabel} values could not be reconciled; monetary comparison requires review.`
            : `No verified sourced ${selectionLabel} is available; monetary comparison cannot be established.`;
          break;
        }

        const claimAmount = selection.fact.amount;
        const claimCurrency = selection.fact.currency;
        const ruleCurrency = normalizeCurrency(rule.currency);
        const ruleCurrencyInvalid = typeof rule.currency === "string" && rule.currency.trim().length > 0 && !ruleCurrency;

        if (!claimCurrency) {
          result = "requires_review";
          needsReview++;
          detail = `The verified ${selectionLabel} has a missing or invalid currency; monetary comparison requires review.`;
        } else if (ruleCurrencyInvalid) {
          result = "requires_review";
          needsReview++;
          detail = "The policy limit has an invalid currency; monetary comparison requires review.";
        } else if (amount != null && !ruleCurrency) {
          result = "requires_review";
          needsReview++;
          detail = "The policy limit has a missing currency; monetary comparison requires review.";
        } else if (amount != null && claimCurrency !== ruleCurrency) {
          result = "requires_review";
          needsReview++;
          detail = `Claim amount currency ${claimCurrency} does not match the policy limit currency ${ruleCurrency}; monetary comparison requires review.`;
        } else {
          const threshold = amount ?? claimAmount.mul(pct ?? 0).div(100);
          result = claimAmount.gt(threshold) ? "limit_applies" : "matched";
          detail = amount != null
            ? `Claim amount from ${selection.fact.key} ${claimAmount.toString()} ${claimCurrency} vs limit ${amount.toString()} ${ruleCurrency}.`
            : `Claim amount from ${selection.fact.key} ${claimAmount.toString()} ${claimCurrency} vs ${pct?.toString() ?? "0"}% of claimed.`;
        }
        break;
      }

      case "deadline":
        result = "requires_review";
        needsReview++;
        detail = "Deadline provision — confirm applicable timeframe manually.";
        break;

      case "condition":
        result = matched ? "matched" : "requires_review";
        if (result === "requires_review") needsReview++;
        detail = matched ? "Condition keywords overlap with claim facts." : "Condition could not be confirmed from claim facts.";
        break;

      default:
        result = matched ? "matched" : "not_matched";
        detail = matched ? "Relevant to claim facts." : "Not relevant to claim facts.";
    }

    evaluations.push({
      ruleId: rule.id,
      ruleType: rule.ruleType,
      outcome: rule.outcome,
      result,
      detail,
      verificationStatus: rule.verificationStatus,
    });
    if (ruleSource.quote) sources.push(ruleSource);
  }

  // Aggregate deterministically.
  const hasVerifiedFacts = verifiedFacts.length > 0;
  let assessment: CoverageEvaluationResult["assessment"];
  let confidence: number;
  if (!hasVerifiedFacts) {
    assessment = "requires_review";
    confidence = 0.3;
  } else if (excludedHits > 0) {
    assessment = "excluded";
    confidence = Math.min(0.95, 0.6 + excludedHits * 0.1);
  } else if (needsReview > evaluations.length * 0.5) {
    assessment = "requires_review";
    confidence = 0.4;
  } else if (matchedCoverage > 0) {
    assessment = needsReview > 0 ? "potentially_covered" : "covered";
    confidence = Math.min(0.9, 0.5 + matchedCoverage * 0.08);
  } else {
    assessment = "unknown";
    confidence = 0.3;
  }

  const verifiedRules = rules.filter((r) => r.verificationStatus === "verified").length;
  const coverageConfidence = rules.length ? verifiedRules / rules.length : 0;
  confidence = Math.round(confidence * (0.5 + coverageConfidence * 0.5) * 100) / 100;

  const explanation =
    assessment === "excluded"
      ? `${excludedHits} exclusion provision(s) match the claim facts. Human review recommended before relying on this result.`
      : assessment === "covered"
        ? `${matchedCoverage} coverage provision(s) match the claim facts and no blocking conditions were found.`
        : assessment === "potentially_covered"
          ? "Coverage provisions match, but some conditions need manual confirmation."
          : assessment === "requires_review"
            ? hasVerifiedFacts
              ? "Too many policy conditions could not be evaluated deterministically; human review required."
              : "No verified claim facts are available to support a coverage decision; human review required."
            : "No coverage rules could be matched to the claim facts.";

  return { assessment, confidence, rulesEvaluated: evaluations, explanation, sources: sources.slice(0, 20) };
}
