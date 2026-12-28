import { useState } from 'react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';

const SCOPES = ['documents', 'timeline', 'messages', 'settlement', 'policy'];

export function AccessGrantManager({ grants, parties, claimId, onChanged }: { grants: any[]; parties: any[]; claimId: string; onChanged: () => void }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ partyId: '', scope: 'documents', accessType: 'view', expiresAt: '' });
  const [busy, setBusy] = useState(false);

  const grant = async () => {
    if (!form.partyId) { toast({ variant: 'destructive', description: 'Select a party.' }); return; }
    setBusy(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/claims/${claimId}/coordination/grants`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ partyId: form.partyId, scope: form.scope, accessType: form.accessType, expiresAt: form.expiresAt || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed');
      toast({ description: 'Access granted.' });
      setOpen(false);
      onChanged();
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Failed' });
    } finally { setBusy(false); }
  };

  const revoke = async (id: string) => {
    const res = await apiFetch(`${API_BASE_URL}/claims/${claimId}/coordination/grants/${id}/revoke`, { method: 'POST' });
    if (res.ok) { toast({ description: 'Access revoked.' }); onChanged(); }
  };

  return (
    <div className="rounded-xl border border-card-border p-3">
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-semibold">Party access</h4>
        <button onClick={() => setOpen(!open)} className="text-xs underline">{open ? 'Close' : '+ Grant access'}</button>
      </div>
      {open && (
        <div className="mt-2 grid gap-2 sm:grid-cols-4">
          <select className="rounded-lg border border-card-border bg-background px-2 py-1.5 text-xs" value={form.partyId} onChange={(e) => setForm({ ...form, partyId: e.target.value })}>
            <option value="">Party…</option>
            {parties.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select className="rounded-lg border border-card-border bg-background px-2 py-1.5 text-xs" value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })}>
            {SCOPES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <select className="rounded-lg border border-card-border bg-background px-2 py-1.5 text-xs" value={form.accessType} onChange={(e) => setForm({ ...form, accessType: e.target.value })}>
            <option value="view">view</option>
            <option value="upload">upload</option>
            <option value="communicate">communicate</option>
          </select>
          <div className="flex gap-1">
            <input type="date" className="w-full rounded-lg border border-card-border bg-background px-2 py-1.5 text-xs" value={form.expiresAt} onChange={(e) => setForm({ ...form, expiresAt: e.target.value })} />
            <button disabled={busy} onClick={grant} className="rounded-full bg-primary px-3 text-xs text-primary-foreground disabled:opacity-50">Grant</button>
          </div>
        </div>
      )}
      {grants?.length > 0 && (
        <ul className="mt-2 space-y-1">
          {grants.map((g: any) => (
            <li key={g.id} className="flex items-center justify-between rounded-lg bg-muted px-2 py-1.5 text-xs">
              <span>{g.party?.name ?? g.partyId} · {g.scope} · {g.accessType}{g.expiresAt && ` · until ${new Date(g.expiresAt).toLocaleDateString()}`}</span>
              <button onClick={() => revoke(g.id)} className="text-red-600 underline">Revoke</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
