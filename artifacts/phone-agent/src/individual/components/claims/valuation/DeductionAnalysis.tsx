export function DeductionAnalysis({ run }: { run: any }) {
  const breakdown = run?.breakdown ?? {};
  const deductions = breakdown.deductions ?? breakdown.items?.filter((i: any) => i.status === 'rejected' || i.status === 'deducted') ?? [];
  if (!deductions.length) {
    return <p className="rounded-xl border border-card-border p-3 text-xs text-muted-foreground">No rejected or deducted items in this valuation.</p>;
  }
  return (
    <div className="rounded-xl border border-card-border p-3">
      <h4 className="text-sm font-semibold">Deduction analysis</h4>
      <ul className="mt-2 space-y-1">
        {deductions.map((d: any, i: number) => (
          <li key={i} className="rounded-lg bg-muted px-2 py-1.5 text-xs">
            <div className="flex justify-between">
              <span className="font-medium">{d.expenseCategory ?? d.procedureCode ?? d.description ?? 'Item'}</span>
              <span>{d.amount != null ? `KES ${Number(d.amount).toLocaleString()}` : ''}</span>
            </div>
            {d.rejectionReason && <p className="text-muted-foreground">Reason: {d.rejectionReason}</p>}
            {d.insurerReason && <p className="text-muted-foreground">Insurer: {d.insurerReason}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}
