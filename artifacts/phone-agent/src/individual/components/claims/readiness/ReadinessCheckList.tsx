const STATUS_STYLE: Record<string, string> = {
  passed: 'text-green-600',
  failed: 'text-red-600',
  warning: 'text-amber-600',
  needs_review: 'text-blue-600',
  not_applicable: 'text-muted-foreground',
};

export function ReadinessCheckList({ checks }: { checks: any[] }) {
  if (!checks?.length) return <p className="text-sm text-muted-foreground">No checks in this assessment.</p>;
  return (
    <ul className="divide-y divide-card-border rounded-xl border border-card-border">
      {checks.map((c: any) => (
        <li key={c.id ?? c.ruleCode} className="flex items-start gap-3 p-3">
          <span className={`mt-0.5 text-xs font-bold uppercase ${STATUS_STYLE[c.status] ?? 'text-muted-foreground'}`}>
            {String(c.status).replace(/_/g, ' ')}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">{c.ruleCode}</p>
            <p className="text-xs text-muted-foreground">{c.description}</p>
            {c.recommendedAction && <p className="mt-1 text-xs text-amber-700">→ {c.recommendedAction}</p>}
          </div>
          <span className="text-[10px] uppercase text-muted-foreground">{c.severity}</span>
        </li>
      ))}
    </ul>
  );
}
