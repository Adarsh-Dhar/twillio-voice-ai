import { createHash } from "crypto";
import { prisma } from "@workspace/db-prisma";
import type { ClaimAnalysis } from "../claimmate";
import { verifyQuotation, normalizeText } from "./sourceVerifier";
import type { ExtractedPage } from "./documentExtractor";
import { logger } from "../../lib/logger";

export interface RawFact {
  key?: unknown;
  value?: unknown;
  file?: unknown;
  page?: unknown;
  quote?: unknown;
  confidence?: unknown;
  currency?: unknown;
}

export interface FilePages {
  fileId: string;
  filename: string;
  pages: ExtractedPage[];
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

const ISO_CURRENCIES = new Set(
  typeof (Intl as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf === "function"
    ? (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("currency")
    : [],
);

/** ISO 4217 alpha-3 currency code recognized by Intl, or null. */
export function parseCurrency(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const c = v.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(c)) return null;
  try {
    new Intl.NumberFormat("en", { style: "currency", currency: c });
  } catch {
    return null;
  }
  // Intl only checks the code's shape — verify it is a real ISO 4217 code.
  if (ISO_CURRENCIES.size > 0 && !ISO_CURRENCIES.has(c)) return null;
  return c;
}

/**
 * Canonical fact keys for financial totals. Historical/AI aliases are
 * normalized so equivalent totals share one key — readiness reconciliation
 * only trusts these canonical totals, never line items.
 */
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

export function normalizeFactKey(key: string): string {
  const k = key.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return FACT_KEY_ALIASES[k] ?? key.trim().slice(0, 200);
}

const MONETARY_KEY = /total|amount|bill|sum|price|cost|fee|paid|claim/i;

/**
 * Canonical numeric string for monetary facts: strips currency symbols,
 * grouping separators and locale prefixes ("Rs. 1,25,000" → "125000").
 * Returns null when the value is not safely parseable — never guesses.
 */
export function normalizeMoneyValue(value: unknown): string | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : null;
  }
  if (typeof value !== "string") return null;
  let s = value.trim().replace(/[₹$€£,\s]/g, "").replace(/^rs\.?/i, "");
  // Multiple dots are grouping separators (e.g. "1.25.000" = 125000), never
  // a decimal point — drop them all. A single dot is the decimal separator.
  if ((s.match(/\./g) ?? []).length > 1) s = s.replace(/\./g, "");
  return /^-?\d+(\.\d+)?$/.test(s) ? s : null;
}

/**
 * Persists AI-extracted fact candidates as ExtractedFact rows.
 * Each fact's quote is verified against independently extracted page text;
 * facts that cannot be tied to a claim document are skipped (fileId is required).
 */
export async function persistExtractedFacts(opts: {
  claimId: string;
  analysis: ClaimAnalysis & { facts?: RawFact[] };
  files: FilePages[];
}): Promise<{ created: number; verified: number; skipped: number }> {
  const facts = Array.isArray(opts.analysis.facts) ? opts.analysis.facts : [];
  let created = 0;
  let verified = 0;
  let skipped = 0;

  for (const raw of facts.slice(0, 100)) {
    const key = str(raw?.key);
    if (!key) { skipped++; continue; }
    const fileName = str(raw?.file);
    const quote = str(raw?.quote);

    // Resolve the source file: explicit filename first, then any file containing the quote.
    let fileEntry = fileName
      ? opts.files.find((f) => f.filename === fileName)
      : undefined;
    let verificationStatus = "unverified";
    let sourcePage: number | null = num(raw?.page);

    if (quote) {
      const candidates = fileEntry ? [fileEntry] : opts.files;
      for (const candidate of candidates) {
        const v = verifyQuotation(quote, candidate.pages);
        if (v.found) {
          fileEntry = candidate;
          verificationStatus = "verified";
          sourcePage = v.pageNumber ?? sourcePage;
          verified++;
          break;
        }
      }
    }

    if (!fileEntry) { skipped++; continue; }

    const value = raw?.value;
    const factKey = normalizeFactKey(key);
    // Monetary facts get a canonical numeric normalizedValue so downstream
    // Decimal reconciliation never parses locale-formatted strings.
    const money = MONETARY_KEY.test(factKey) ? normalizeMoneyValue(value) : null;
    const normalizedValue =
      money ??
      (typeof value === "string" ? value.slice(0, 500) : value != null ? String(value).slice(0, 500) : null);
    const dedupeKey = createHash("sha256")
      .update(
        [
          opts.claimId,
          fileEntry.fileId,
          factKey,
          sourcePage != null ? String(sourcePage) : "",
          normalizeText(quote ?? ""),
          normalizeText(normalizedValue ?? ""),
        ].join("|"),
      )
      .digest("hex");

    const candidate = {
      value: (value ?? null) as object,
      normalizedValue,
      sourcePage,
      sourceQuote: quote?.slice(0, 2000) ?? null,
      currency: parseCurrency(raw?.currency),
      confidence: num(raw?.confidence),
      // An unverified re-extraction may promote itself, but must never downgrade
      // a verified fact — that is handled by the conditional update below.
      ...(verificationStatus === "verified" ? { verificationStatus } : {}),
    };

    try {
      const existing = await prisma.extractedFact.findUnique({
        where: { dedupeKey },
        select: { id: true, verificationStatus: true },
      });
      if (existing?.verificationStatus === "verified") {
        // Preserve user/AI-verified facts untouched.
        skipped++;
        continue;
      }
      if (existing) {
        await prisma.extractedFact.update({
          where: { id: existing.id },
          data: candidate,
        });
      } else {
        await prisma.extractedFact.create({
          data: {
            claimId: opts.claimId,
            fileId: fileEntry.fileId,
            factKey,
            verificationStatus,
            dedupeKey,
            ...candidate,
          },
        });
      }
      created++;
    } catch (err) {
      // Unique-key race between concurrent analyses — treat as already persisted.
      logger.warn({ err: (err as Error).message, claimId: opts.claimId }, "extracted fact upsert failed");
      skipped++;
    }
  }
  return { created, verified, skipped };
}
