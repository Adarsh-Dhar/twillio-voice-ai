export function PartyResponsibilityBoard({ responsibilities, suggestions }: { responsibilities: any[]; suggestions: any[] }) {
  return (
    <div className="rounded-xl border border-card-border p-3">
      <h4 className="text-sm font-semibold">Party responsibilities</h4>
      {suggestions?.length > 0 && (
        <div className="mt-2 rounded-lg bg-blue-50 p-2 dark:bg-blue-950/20">
          <p className="text-xs font-medium text-blue-800 dark:text-blue-200">Suggested next steps</p>
          <ul className="mt-1 space-y-0.5 text-xs">
            {suggestions.map((s: any, i: number) => <li key={i}>• {typeof s === 'string' ? s : s.message ?? s.title ?? JSON.stringify(s)}</li>)}
          </ul>
        </div>
      )}
      {!responsibilities?.length ? <p className="mt-2 text-xs text-muted-foreground">No parties on this claim yet.</p> : (
        <ul className="mt-2 space-y-1">
          {responsibilities.map((r: any, i: number) => (
            <li key={r.partyId ?? i} className="rounded-lg bg-muted px-2 py-1.5 text-xs">
              <span className="font-medium">{r.partyName ?? r.name ?? 'Party'}</span>
              <span className="ml-2 text-muted-foreground">
                {r.responsibilities?.length ? r.responsibilities.join(', ') : r.role ?? ''}
                {r.openRequests > 0 && ` · ${r.openRequests} open request(s)`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
