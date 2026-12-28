const fmt = (n: any) => (n == null ? '—' : `KES ${Number(n).toLocaleString()}`);

export function ValuationHistory({ runs }: { runs: any[] }) {
  if (!runs?.length) return null;
  return (
    <div>
      <h4 className="mb-2 text-sm font-semibold">Valuation history</h4>
      <ul className="space-y-1">
        {runs.map((r: any) => (
          <li key={r.id} className="flex items-center justify-between rounded-lg border border-card-border px-3 py-2 text-xs">
            <span>
              v{r.version ?? '—'} · {r.currency ?? 'KES'}
              {r.benchmarkUsed ? ' · benchmarked' : ''}
            </span>
            <span className="text-muted-foreground">
              {r.authoritativeTotal != null ? fmt(r.authoritativeTotal) : fmt(r.totalAmount)} · {r.matchConfidence ?? '—'} · {new Date(r.createdAt).toLocaleString()}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
