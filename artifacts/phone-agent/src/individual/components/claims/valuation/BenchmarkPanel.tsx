export function BenchmarkPanel({ benchmarks }: { benchmarks: any[] }) {
  if (!benchmarks?.length) return <p className="text-xs text-muted-foreground">No benchmark data available for this category.</p>;
  return (
    <div className="rounded-xl border border-card-border p-3">
      <h4 className="text-sm font-semibold">Market benchmarks</h4>
      <p className="mt-0.5 text-[11px] text-muted-foreground">Typical insurer ranges for comparable claims — reference only, not a valuation.</p>
      <ul className="mt-2 space-y-1">
        {benchmarks.map((b: any, i: number) => (
          <li key={i} className="flex items-center justify-between rounded-lg bg-muted px-2 py-1.5 text-xs">
            <span>{b.label ?? b.category ?? b.expenseCategory}</span>
            <span className="font-medium">
              {b.minAmount != null || b.maxAmount != null
                ? `KES ${Number(b.minAmount ?? 0).toLocaleString()} – ${Number(b.maxAmount ?? 0).toLocaleString()}`
                : b.value != null ? `KES ${Number(b.value).toLocaleString()}` : '—'}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-1 text-[10px] text-muted-foreground">Source: {benchmarks[0]?.source ?? 'internal'} · {benchmarks[0]?.region ?? ''}</p>
    </div>
  );
}
