export function ReadinessBlockerCard({ assessment }: { assessment: any }) {
  const checks = (assessment?.checks ?? []).filter((c: any) => c.severity === 'blocker' && c.status !== 'passed' && c.status !== 'not_applicable');
  if (!checks.length) return null;
  return (
    <div className="rounded-xl border border-red-300 bg-red-50 p-4 dark:bg-red-950/30">
      <h4 className="text-sm font-semibold text-red-700">Blockers</h4>
      <ul className="mt-2 space-y-1">
        {checks.map((c: any) => (
          <li key={c.id ?? c.ruleCode} className="text-sm">
            <span className="font-medium">{c.ruleCode}</span> — {c.description}
            {c.recommendedAction && <span className="block text-xs text-muted-foreground">{c.recommendedAction}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
