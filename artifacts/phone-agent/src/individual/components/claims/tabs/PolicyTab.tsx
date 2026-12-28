import { Link } from 'wouter';

export function PolicyTab({ claim }: { claim: any }) {
  const p = claim.policy;
  if (!p) {
    return (
      <div className="text-sm text-muted-foreground">
        <p>No policy linked to this claim yet.</p>
        <Link href="/policies" className="mt-2 inline-block text-xs underline">Manage policies →</Link>
      </div>
    );
  }
  const rows: [string, any][] = [
    ['Policy number', p.policyNumber],
    ['Type', p.policyType?.replace(/_/g, ' ')],
    ['Status', p.status],
    ['Effective', p.effectiveFrom ? `${new Date(p.effectiveFrom).toLocaleDateString()} → ${p.effectiveTo ? new Date(p.effectiveTo).toLocaleDateString() : 'open'}` : '—'],
    ['Sum insured', p.sumInsured ? `${p.currency ?? ''} ${p.sumInsured}` : '—'],
    ['Insurer', p.insurerContact?.name ?? p.insurerContact?.business],
  ];
  return (
    <div>
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Insurance policy</h3>
        <Link href={`/policies/${p.id}`} className="text-xs underline">Open policy →</Link>
      </div>
      <dl className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
        {rows.filter(([, v]) => v != null && v !== '').map(([k, v]) => (
          <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd>{String(v)}</dd></div>
        ))}
      </dl>
      {p.clauses?.length > 0 && (
        <div className="mt-3">
          <h4 className="text-sm font-semibold">Indexed clauses ({p.clauses.length})</h4>
          <ul className="mt-1 space-y-1 text-sm">
            {p.clauses.slice(0, 30).map((c: any) => (
              <li key={c.id} className="border-l-2 border-card-border pl-2 text-xs">
                <b>{[c.clauseNumber, c.title].filter(Boolean).join(' ') || 'clause'}:</b> {String(c.clauseText ?? c.text).slice(0, 160)}
                {c.pageNumber != null && ` (p.${c.pageNumber})`}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
