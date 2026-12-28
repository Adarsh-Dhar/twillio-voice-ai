import { prisma } from "@workspace/db-prisma";

/**
 * Benchmark retrieval. Only returns observations from datasets that have been
 * reviewed and approved by a platform administrator — never fabricates
 * benchmarks. Callers must surface sourceReliability alongside any comparison.
 */

export interface BenchmarkMatch {
  procedureCode: string;
  region: string | null;
  observedLow: string;
  observedMedian: string;
  observedHigh: string;
  currency: string;
  sampleSize: number | null;
  source: string;
  sourceUrl: string | null;
  license: string | null;
  methodology: string | null;
  sourceReliability: string;
  approvalStatus: string;
  datasetEffectiveDate: Date | null;
  datasetExpiryDate: Date | null;
  observedAt: Date | null;
}

const AUTHORITATIVE_RELIABILITY = ["official", "licensed"] as const;

export async function findBenchmarks(opts: {
  procedureCode: string;
  jurisdiction?: string | null;
  region?: string | null;
}): Promise<BenchmarkMatch[]> {
  const now = new Date();
  const observations = await prisma.costBenchmarkObservation.findMany({
    where: {
      procedureCode: { equals: opts.procedureCode, mode: "insensitive" },
      ...(opts.region ? { OR: [{ region: opts.region }, { region: null }] } : {}),
      dataset: {
        approvalStatus: "approved",
        sourceReliability: { in: [...AUTHORITATIVE_RELIABILITY] },
        ...(opts.jurisdiction ? { jurisdiction: opts.jurisdiction } : {}),
        AND: [
          { OR: [{ effectiveDate: null }, { effectiveDate: { lte: now } }] },
          { OR: [{ expiryDate: null }, { expiryDate: { gt: now } }] },
        ],
      },
    },
    include: { dataset: true },
    orderBy: { observedAt: "desc" },
    take: 10,
  });

  return observations.map((o) => ({
    procedureCode: o.procedureCode,
    region: o.region,
    observedLow: o.observedLow.toString(),
    observedMedian: o.observedMedian.toString(),
    observedHigh: o.observedHigh.toString(),
    currency: o.currency,
    sampleSize: o.sampleSize,
    source: o.dataset.source,
    sourceUrl: o.dataset.sourceUrl,
    license: o.dataset.license,
    methodology: o.dataset.methodology,
    sourceReliability: o.dataset.sourceReliability,
    approvalStatus: o.dataset.approvalStatus,
    datasetEffectiveDate: o.dataset.effectiveDate,
    datasetExpiryDate: o.dataset.expiryDate,
    observedAt: o.observedAt,
  }));
}

/**
 * Register a benchmark dataset + observations. Imported datasets always land
 * as `pending_review` / `unverified` — only an administrator approval can
 * promote the reliability classification used by findBenchmarks().
 */
export async function importBenchmarkDataset(opts: {
  jurisdiction?: string | null;
  region?: string | null;
  procedureCode?: string | null;
  providerCategory?: string | null;
  source: string;
  sourceUrl?: string | null;
  license?: string | null;
  methodology?: string | null;
  provenanceHash?: string | null;
  submittedBy?: string | null;
  effectiveDate?: Date | null;
  expiryDate?: Date | null;
  observations: {
    procedureCode: string;
    region?: string | null;
    observedLow: string;
    observedMedian: string;
    observedHigh: string;
    currency?: string;
    sampleSize?: number | null;
    observedAt?: Date | null;
  }[];
}) {
  const dataset = await prisma.costBenchmarkDataset.create({
    data: {
      jurisdiction: opts.jurisdiction ?? null,
      region: opts.region ?? null,
      procedureCode: opts.procedureCode ?? null,
      providerCategory: opts.providerCategory ?? null,
      source: opts.source,
      sourceUrl: opts.sourceUrl ?? null,
      license: opts.license ?? null,
      methodology: opts.methodology ?? null,
      provenanceHash: opts.provenanceHash ?? null,
      submittedBy: opts.submittedBy ?? null,
      // Submitters can never self-declare reliability — review decides.
      sourceReliability: "unverified",
      approvalStatus: "pending_review",
      effectiveDate: opts.effectiveDate ?? null,
      expiryDate: opts.expiryDate ?? null,
      observations: {
        create: opts.observations.map((o) => ({
          procedureCode: o.procedureCode,
          region: o.region ?? null,
          observedLow: o.observedLow,
          observedMedian: o.observedMedian,
          observedHigh: o.observedHigh,
          currency: o.currency ?? "INR",
          sampleSize: o.sampleSize ?? null,
          observedAt: o.observedAt ?? null,
        })),
      },
    },
    include: { observations: true },
  });
  return dataset;
}
