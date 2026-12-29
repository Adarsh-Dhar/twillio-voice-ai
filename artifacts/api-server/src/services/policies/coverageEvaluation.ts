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

function toDecimal(v: unknown): Decimal | null {
  if (typeof v === "number" && Number.isFinite(v)) {
    try {
      return new Decimal(v);
    } catch {
      return null;
    }
  }
  if (typeof v === "string") {
    try {
      const amount = new Decimal(v.replace(/[,%\s]/g, ""));
      return amount.isFinite() ? amount : null;
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeCurrency(currency: string | null | undefined): string | null {
  const normalized = currency?.trim().toUpperCase();
  return normalized || null;
}

function toNumber(v: unknown): number | null {
  const amount = toDecimal(v);
  if (amount == null || !amount.isInteger() || amount.abs().gt(Number.MAX_SAFE_INTEGER)) return null;
  return amount.toNumber();
}

function verifiedFinancialAmount(facts: ClaimFactView[]): { amount: Decimal; currency: string | null } | null {
  for (const f of facts) {
    if (!f.verified || !/amount|claimed|bill|total/i.test(f.key) || !hasUsableSource(f)) continue;
    const amount = toDecimal(f.value);
    if (amount != null) return { amount, currency: normalizeCurrency(f.currency) };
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
  const financialAmount = verifiedFinancialAmount(verifiedFacts);
  const claimAmount = financialAmount?.amount ?? null;
  const claimCurrency = financialAmount?.currency ?? normalizeCurrency(claim.policy?.currency);
  const claimDate = findClaimDate(verifiedFacts);
  const policyStart = claim.policy?.effectiveFrom ?? version.effectiveFrom ?? null;

  const evaluations: RuleEvaluation[] = [];
  const sources: CoverageEvaluationResult["sources"] = [];
  let excludedHits = 0;
  let matchedCoverage = 0;
  let needsReview = 0;
  let limitChecks = 0;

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
        limitChecks++;
        const amount = toDecimal(rule.amountLimit);
        const pct = toDecimal(rule.percentageLimit);
        const ruleCurrency = normalizeCurrency(rule.currency) ?? normalizeCurrency(claim.policy?.currency);

        if (amount == null && pct == null) {
          result = "requires_review";
          needsReview++;
          detail = "Limit rule exists but its numeric limit value is missing.";
        } else if (claimAmount == null || (amount != null && !claimCurrency) || (amount != null && !ruleCurrency)) {
          result = "requires_review";
          needsReview++;
          detail = "Limit rule exists but claim or rule currency is missing; monetary comparison cannot be established.";
        } else if (amount != null && claimCurrency !== ruleCurrency) {
          result = "requires_review";
          needsReview++;
          detail = `Claim amount currency ${claimCurrency} does not match the policy limit currency ${ruleCurrency}; monetary comparison requires review.`;
        } else {
          const threshold = amount ?? claimAmount.mul(pct ?? 0).div(100);
          result = claimAmount.gt(threshold) ? "limit_applies" : "matched";
          detail = amount != null
            ? `Claim amount ${claimAmount.toString()} ${claimCurrency} vs limit ${amount.toString()} ${ruleCurrency}.`
            : `Claim amount ${claimAmount.toString()} ${claimCurrency} vs ${pct?.toString() ?? "0"}% of claimed.`;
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
