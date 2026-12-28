import { useEffect, useState } from 'react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';

export function PolicyVersionComparison({ policyId, versions }: { policyId: string; versions: any[] }) {
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [result, setResult] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (versions?.length >= 2) { setA(versions[1]?.id ?? ''); setB(versions[0]?.id ?? ''); }
  }, [versions]);

  const compare = async () => {
    if (!a || !b || a === b) return;
    setLoading(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/policies/${policyId}/versions/compare?a=${a}&b=${b}`);
      if (res.ok) setResult(await res.json());
    } finally { setLoading(false); }
  };

  if (!versions || versions.length < 2) {
    return <p className="text-xs text-muted-foreground">At least two policy versions are needed to compare.</p>;
  }

  const changes: any[] = result?.changes ?? result?.diffs ?? result?.summary?.changes ?? [];

  return (
    <div>
      <div className="flex items-center gap-2">
        <select className="rounded-lg border border-card-border bg-background px-2 py-1 text-xs" value={a} onChange={(e) => setA(e.target.value)}>
          {versions.map((v: any) => <option key={v.id} value={v.id}>v{v.versionNumber}</option>)}
        </select>
        <span className="text-xs text-muted-foreground">vs</span>
        <select className="rounded-lg border border-card-border bg-background px-2 py-1 text-xs" value={b} onChange={(e) => setB(e.target.value)}>
          {versions.map((v: any) => <option key={v.id} value={v.id}>v{v.versionNumber}</option>)}
        </select>
        <button onClick={compare} disabled={loading || !a || !b || a === b} className="rounded-full border border-card-border px-2 py-0.5 text-[11px] disabled:opacity-50">
          {loading ? 'Comparing…' : 'Compare'}
        </button>
      </div>
      {result && (
        <div className="mt-2 rounded-lg border border-card-border p-3 text-xs">
          {changes.length === 0 ? (
            <p className="text-muted-foreground">{result.identical ? 'Versions are identical.' : 'No structured differences detected.'}</p>
          ) : (
            <ul className="space-y-1">
              {changes.map((c: any, i: number) => (
                <li key={i} className="flex justify-between rounded bg-muted px-2 py-1">
                  <span>{c.label ?? c.field ?? c.type ?? 'change'}</span>
                  <span className={c.type === 'removed' ? 'text-red-600' : c.type === 'added' ? 'text-green-600' : 'text-amber-600'}>
                    {c.type ?? ''}{c.before != null && c.after != null ? ` ${c.before} → ${c.after}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
