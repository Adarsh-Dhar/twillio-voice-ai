import { useState } from 'react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';

export function ExternalShareManager({ shares, claimId, onChanged }: { shares: any[]; claimId: string; onChanged: () => void }) {
  const { toast } = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);

  const revoke = async (id: string) => {
    setBusyId(id);
    try {
      const res = await apiFetch(`${API_BASE_URL}/claims/${claimId}/coordination/shares/${id}/revoke`, { method: 'POST' });
      if (!res.ok) throw new Error('Failed');
      toast({ description: 'Share revoked.' });
      onChanged();
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Failed' });
    } finally { setBusyId(null); }
  };

  if (!shares?.length) return null;
  return (
    <div className="rounded-xl border border-card-border p-3">
      <h4 className="text-sm font-semibold">Active shares</h4>
      <ul className="mt-2 space-y-1">
        {shares.map((s: any) => (
          <li key={s.id} className="flex items-center justify-between rounded-lg bg-muted px-2 py-1.5 text-xs">
            <span>
              {s.purpose ?? 'document'} · {s.accessCount ?? 0} access(es)
              {s.expiresAt && ` · expires ${new Date(s.expiresAt).toLocaleDateString()}`}
            </span>
            <button disabled={busyId === s.id} onClick={() => revoke(s.id)} className="text-red-600 underline disabled:opacity-50">Revoke</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
