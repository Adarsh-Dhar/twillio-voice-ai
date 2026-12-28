import { useEffect, useState } from 'react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';

export function PolicyRuleView({ policyId, versionId }: { policyId: string; versionId: string }) {
  const [rules, setRules] = useState<any[]>([]);

  useEffect(() => {
    if (!versionId) { setRules([]); return; }
    apiFetch(`${API_BASE_URL}/policies/${policyId}/versions/${versionId}/rules`)
      .then((r) => (r.ok ? r.json() : []))
      .then(setRules)
      .catch(() => setRules([]));
  }, [policyId, versionId]);

  if (!versionId) return null;
  return (
    <div>
      <h4 className="mb-1 text-sm font-semibold">Coverage rules ({rules.length})</h4>
      {!rules.length ? (
        <p className="text-xs text-muted-foreground">No rules extracted — run Analyze on this version.</p>
      ) : (
        <ul className="space-y-1">
          {rules.map((r: any) => (
            <li key={r.id} className="rounded-lg border border-card-border px-3 py-2 text-xs">
              <p className="font-medium">
                {r.ruleType ?? 'rule'}{r.coverageName ? ` · ${r.coverageName}` : ''}
                {r.clause && <span className="ml-1 text-muted-foreground">· clause {r.clause.clauseNumber ?? ''} {r.clause.title ?? ''}</span>}
              </p>
              {r.summary && <p className="mt-0.5 text-muted-foreground">{r.summary}</p>}
              {r.conditions && <p className="mt-0.5 text-muted-foreground">Conditions: {JSON.stringify(r.conditions).slice(0, 200)}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
