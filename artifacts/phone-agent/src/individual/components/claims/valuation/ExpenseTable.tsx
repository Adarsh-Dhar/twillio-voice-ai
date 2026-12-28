const fmt = (n: any, currency = 'INR') => (n == null ? '—' : `${currency} ${Number(n).toLocaleString()}`);

export function ExpenseTable({ expenses }: { expenses: any[] }) {
  if (!expenses?.length) return <p className="text-xs text-muted-foreground">No expense items extracted yet.</p>;
  return (
    <div className="overflow-x-auto rounded-xl border border-card-border">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-card-border text-left text-muted-foreground">
            <th className="px-3 py-2">Category</th>
            <th className="px-3 py-2">Description</th>
            <th className="px-3 py-2 text-right">Claimed</th>
            <th className="px-3 py-2">Code</th>
            <th className="px-3 py-2">Verified</th>
          </tr>
        </thead>
        <tbody>
          {expenses.map((e: any) => (
            <tr key={e.id} className="border-b border-card-border last:border-0">
              <td className="px-3 py-2 font-medium">{e.normalizedCategory ?? '—'}</td>
              <td className="px-3 py-2">{e.description ?? '—'}</td>
              <td className="px-3 py-2 text-right">{fmt(e.claimedAmount, e.currency)}</td>
              <td className="px-3 py-2">{e.procedureCode ?? '—'}</td>
              <td className="px-3 py-2">
                <span className={e.verificationStatus === 'verified' ? 'text-green-600' : 'text-amber-600'}>{e.verificationStatus}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
