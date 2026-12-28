import { useState } from 'react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';

export function DocumentRequestForm({ claimId, parties, onDone }: { claimId: string; parties: any[]; onDone: () => void }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ title: '', description: '', documentType: '', partyId: '', dueAt: '' });
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (!form.title.trim()) { toast({ variant: 'destructive', description: 'Title is required.' }); return; }
    setSaving(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/claims/${claimId}/coordination/requests`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: form.title.trim(),
          description: form.description || undefined,
          documentType: form.documentType || undefined,
          partyId: form.partyId || undefined,
          dueAt: form.dueAt || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed');
      toast({ description: 'Document request created.' });
      setForm({ title: '', description: '', documentType: '', partyId: '', dueAt: '' });
      setOpen(false);
      onDone();
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Failed' });
    } finally { setSaving(false); }
  };

  if (!open) {
    return <button onClick={() => setOpen(true)} className="rounded-full bg-primary px-3 py-1.5 text-xs text-primary-foreground">+ Request document</button>;
  }
  return (
    <div className="space-y-2 rounded-xl border border-card-border p-3">
      <input className="w-full rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" placeholder="What document is needed? *" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
      <textarea className="w-full rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" placeholder="Instructions for the requester" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
      <div className="grid gap-2 sm:grid-cols-3">
        <input className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" placeholder="Document type" value={form.documentType} onChange={(e) => setForm({ ...form, documentType: e.target.value })} />
        <select className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" value={form.partyId} onChange={(e) => setForm({ ...form, partyId: e.target.value })}>
          <option value="">No specific party</option>
          {parties.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <input type="date" className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" value={form.dueAt} onChange={(e) => setForm({ ...form, dueAt: e.target.value })} />
      </div>
      <div className="flex gap-2">
        <button disabled={saving} onClick={submit} className="rounded-full bg-primary px-3 py-1 text-xs text-primary-foreground disabled:opacity-50">{saving ? 'Creating…' : 'Create request'}</button>
        <button onClick={() => setOpen(false)} className="rounded-full border border-card-border px-3 py-1 text-xs">Cancel</button>
      </div>
    </div>
  );
}
