import { useState } from 'react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';

export function PolicyVersionHistory({ policyId, versions, onChanged }: { policyId: string; versions: any[]; onChanged: () => void }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  const act = async (fn: () => Promise<Response>, ok: string) => {
    setBusy(true);
    try {
      const res = await fn();
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed');
      toast({ description: ok });
      onChanged();
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Failed' });
    } finally { setBusy(false); }
  };

  const ensure = () => act(() => apiFetch(`${API_BASE_URL}/policies/${policyId}/versions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }), 'Version ready.');
  const newVersion = () => act(() => apiFetch(`${API_BASE_URL}/policies/${policyId}/versions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ newVersion: true }) }), 'New version created.');
  const analyze = (id: string) => act(() => apiFetch(`${API_BASE_URL}/policies/${policyId}/versions/${id}/analyze`, { method: 'POST' }), 'Analysis complete.');

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-sm font-semibold">Policy versions</h3>
        <div className="flex gap-2">
          <button disabled={busy} onClick={ensure} className="rounded-full border border-card-border px-2 py-0.5 text-[11px] disabled:opacity-50">Ensure current</button>
          <button disabled={busy} onClick={newVersion} className="rounded-full border border-card-border px-2 py-0.5 text-[11px] disabled:opacity-50">+ New version</button>
        </div>
      </div>
      {!versions?.length ? (
        <p className="text-xs text-muted-foreground">No versions yet — create one to enable comparison and coverage analysis.</p>
      ) : (
        <ul className="space-y-1">
          {versions.map((v: any) => (
            <li key={v.id} className="flex items-center justify-between rounded-lg border border-card-border px-3 py-2 text-xs">
              <span>
                v{v.versionNumber}
                {v.status && ` · ${v.status}`}
                {v.effectiveFrom && ` · from ${new Date(v.effectiveFrom).toLocaleDateString()}`}
                {v.effectiveTo && ` · to ${new Date(v.effectiveTo).toLocaleDateString()}`}
                {v.analyzedAt && ` · analyzed ${new Date(v.analyzedAt).toLocaleDateString()}`}
              </span>
              <button disabled={busy} onClick={() => analyze(v.id)} className="rounded-full border border-card-border px-2 py-0.5 disabled:opacity-50">Analyze</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
