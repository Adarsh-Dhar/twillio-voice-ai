import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';
import { useState } from 'react';

export function ExternalClaimReference({ claimId, integrations, onChanged }: { claimId: string; integrations: any[]; onChanged?: () => void }) {
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ externalClaimId: '', externalPolicyId: '', externalStatus: '', integrationId: '' });

  const submit = async () => {
    if (!form.externalClaimId.trim()) {
      toast({ variant: 'destructive', description: 'Enter the external claim ID.' });
      return;
    }
    setSaving(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/claims/${claimId}/integrations/references`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          externalClaimId: form.externalClaimId.trim(),
          externalPolicyId: form.externalPolicyId.trim() || undefined,
          externalStatus: form.externalStatus.trim() || undefined,
          integrationId: form.integrationId || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed');
      toast({ description: 'External reference saved.' });
      setForm({ externalClaimId: '', externalPolicyId: '', externalStatus: '', integrationId: '' });
      onChanged?.();
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Failed' });
    } finally { setSaving(false); }
  };

  return (
    <div className="rounded-xl border border-card-border p-3">
      <h4 className="text-sm font-semibold">External claim reference</h4>
      <p className="mt-0.5 text-xs text-muted-foreground">Link this claim to the insurer's own claim/policy number for portal or API tracking.</p>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <input className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" placeholder="External claim ID *" value={form.externalClaimId} onChange={(e) => setForm({ ...form, externalClaimId: e.target.value })} />
        <input className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" placeholder="External policy ID" value={form.externalPolicyId} onChange={(e) => setForm({ ...form, externalPolicyId: e.target.value })} />
        <input className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" placeholder="External status (optional)" value={form.externalStatus} onChange={(e) => setForm({ ...form, externalStatus: e.target.value })} />
        <select className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" value={form.integrationId} onChange={(e) => setForm({ ...form, integrationId: e.target.value })}>
          <option value="">Auto (insurer's integration)</option>
          {(integrations ?? []).map((i: any) => (
            <option key={i.integrationId} value={i.integrationId}>{i.insurerName ?? i.adapterKey}</option>
          ))}
        </select>
      </div>
      <button disabled={saving} onClick={submit} className="mt-2 rounded-full bg-primary px-3 py-1 text-xs text-primary-foreground disabled:opacity-50">
        {saving ? 'Saving…' : 'Save reference'}
      </button>
    </div>
  );
}
