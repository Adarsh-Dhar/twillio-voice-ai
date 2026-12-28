import { prisma } from "@workspace/db-prisma";

/**
 * Benchmark retrieval. Only returns observations from datasets whose source
 * reliability is declared — never fabricates benchmarks. Callers must surface
 * sourceReliability alongside any comparison.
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
  sourceReliability: string;
  datasetEffectiveDate: Date | null;
  datasetExpiryDate: Date | null;
}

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
        ...(opts.jurisdiction ? { jurisdiction: opts.jurisdiction } : {}),
        OR: [{ expiryDate: null }, { expiryDate: { gt: now } }],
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
    sourceReliability: o.dataset.sourceReliability,
    datasetEffectiveDate: o.dataset.effectiveDate,
    datasetExpiryDate: o.dataset.expiryDate,
  }));
}

/** Register a benchmark dataset + observations (admin/import path). */
export async function importBenchmarkDataset(opts: {
  jurisdiction?: string | null;
  region?: string | null;
  procedureCode?: string | null;
  providerCategory?: string | null;
  source: string;
  sourceReliability: "official" | "licensed" | "aggregator" | "unverified";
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
      sourceReliability: opts.sourceReliability,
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
