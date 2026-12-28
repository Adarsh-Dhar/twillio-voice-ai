const fmt = (n: any) => (n == null ? '—' : `KES ${Number(n).toLocaleString()}`);

export function SettlementComparison({ comparison }: { comparison: any }) {
  if (!comparison) return null;
  const { insurerAmount, verifiedAmount, userContestedAmount, differences } = comparison;
  return (
    <div className="rounded-xl border border-card-border p-3">
      <h4 className="text-sm font-semibold">Settlement comparison</h4>
      <div className="mt-2 grid grid-cols-3 gap-2 text-center">
        <div><p className="text-[10px] uppercase text-muted-foreground">Insurer</p><p className="text-sm font-bold">{fmt(insurerAmount)}</p></div>
        <div><p className="text-[10px] uppercase text-muted-foreground">Verified total</p><p className="text-sm font-bold text-green-600">{fmt(verifiedAmount)}</p></div>
        <div><p className="text-[10px] uppercase text-muted-foreground">Contested</p><p className="text-sm font-bold text-amber-600">{fmt(userContestedAmount)}</p></div>
      </div>
      {differences?.length > 0 && (
        <ul className="mt-2 space-y-1 text-xs">
          {differences.map((d: any, i: number) => (
            <li key={i} className="flex justify-between rounded bg-muted px-2 py-1">
              <span>{d.label ?? d.expenseCategory ?? d.description}</span>
              <span className={Number(d.difference) > 0 ? 'text-red-600' : 'text-green-600'}>{fmt(d.difference)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
