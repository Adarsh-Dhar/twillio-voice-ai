import { useEffect, useState } from 'react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';

export function PolicyCoverageSummary({ policyId, claimId, versions }: { policyId: string; claimId?: string; versions: any[] }) {
  const [versionId, setVersionId] = useState('');
  const [result, setResult] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (versions?.length) setVersionId((v) => v || versions[0]?.id || '');
  }, [versions]);

  const evaluate = async () => {
    if (!claimId) return;
    setLoading(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/policies/${policyId}/coverage-evaluate`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ claimId, versionId: versionId || undefined }),
      });
      if (res.ok) setResult(await res.json());
    } finally { setLoading(false); }
  };

  if (!claimId) return null;

  const rules: any[] = result?.rules ?? result?.evaluations ?? result?.items ?? [];

  return (
    <div>
      <h4 className="mb-1 text-sm font-semibold">Coverage evaluation</h4>
      <div className="flex items-center gap-2">
        <select className="rounded-lg border border-card-border bg-background px-2 py-1 text-xs" value={versionId} onChange={(e) => setVersionId(e.target.value)}>
          <option value="">Latest version</option>
          {(versions ?? []).map((v: any) => <option key={v.id} value={v.id}>v{v.versionNumber}</option>)}
        </select>
        <button onClick={evaluate} disabled={loading} className="rounded-full border border-card-border px-3 py-1 text-xs disabled:opacity-50">
          {loading ? 'Evaluating…' : 'Evaluate claim coverage'}
        </button>
      </div>
      {result && (
        <div className="mt-2 rounded-lg border border-card-border p-3 text-xs">
          {rules.length === 0 ? (
            <pre className="overflow-x-auto">{JSON.stringify(result, null, 2).slice(0, 2000)}</pre>
          ) : (
            <ul className="space-y-1">
              {rules.map((r: any, i: number) => (
                <li key={i} className="flex justify-between rounded bg-muted px-2 py-1">
                  <span>{r.rule ?? r.coverageName ?? r.name ?? `Rule ${i + 1}`}</span>
                  <span className={r.covered === true || r.status === 'covered' ? 'text-green-600' : r.covered === false || r.status === 'excluded' ? 'text-red-600' : 'text-amber-600'}>
                    {r.status ?? (r.covered === true ? 'covered' : r.covered === false ? 'not covered' : 'review')}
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
