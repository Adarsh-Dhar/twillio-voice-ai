import { useState } from 'react';
import { Check, LoaderCircle, Plus, X } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';

export interface ClaimAction {
  id: string;
  title: string;
  description?: string | null;
  category: string;
  status: 'proposed' | 'active' | 'completed' | 'cancelled' | 'blocked';
  dueAt?: string | null;
  completedAt?: string | null;
  reminderEnabled?: boolean;
  responsibleParty?: { id: string; role: string; name: string } | null;
}

const CATEGORIES = ['document_submission', 'insurer_follow_up', 'hospital_follow_up', 'appeal', 'deadline', 'other'];
const input = 'w-full rounded-xl border border-card-border bg-background px-3 py-2 text-sm text-foreground';
const button = 'rounded-full border border-card-border px-3 py-1.5 text-xs disabled:opacity-50';

export function ActionCard({ action, claimId, onChanged }: { action: ClaimAction; claimId: string; onChanged: () => void }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const act = async (verb: string) => {
    setBusy(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/claims/${claimId}/actions/${action.id}/${verb}`, { method: 'POST' });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Failed');
      onChanged();
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Failed' });
    } finally {
      setBusy(false);
    }
  };
  const statusColor =
    action.status === 'active' ? 'text-blue-600' :
    action.status === 'completed' ? 'text-green-600' :
    action.status === 'cancelled' ? 'text-muted-foreground line-through' : 'text-amber-600';
  const overdue = action.status === 'active' && action.dueAt && new Date(action.dueAt) < new Date();
  return (
    <div className="rounded-xl border border-card-border p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-sm font-medium">{action.title}</p>
          {action.description && <p className="mt-0.5 text-xs text-muted-foreground">{action.description}</p>}
          <p className="mt-1 text-xs text-muted-foreground">
            {action.category.replace(/_/g, ' ')} · <span className={statusColor}>{action.status}</span>
            {action.responsibleParty && ` · ${action.responsibleParty.name}`}
            {action.dueAt && ` · due ${new Date(action.dueAt).toLocaleDateString()}${overdue ? ' (overdue)' : ''}`}
          </p>
        </div>
        <div className="flex gap-1">
          {action.status === 'proposed' && (
            <button className={button} disabled={busy} onClick={() => act('approve')} title="Approve"><Check className="h-3.5 w-3.5" /></button>
          )}
          {(action.status === 'proposed' || action.status === 'active') && (
            <>
              <button className={button} disabled={busy} onClick={() => act('complete')} title="Complete"><Check className="h-3.5 w-3.5" /></button>
              <button className={button} disabled={busy} onClick={() => act('cancel')} title="Cancel"><X className="h-3.5 w-3.5" /></button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function ActionForm({ claimId, parties, onCreated }: {
  claimId: string;
  parties: { id: string; name: string; role: string }[];
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('other');
  const [dueAt, setDueAt] = useState('');
  const [partyId, setPartyId] = useState('');
  const [description, setDescription] = useState('');

  const submit = async () => {
    if (!title.trim()) return;
    setBusy(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/claims/${claimId}/actions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title, category, description: description || undefined,
          dueAt: dueAt || undefined, responsiblePartyId: partyId || undefined,
        }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Failed');
      setTitle(''); setDescription(''); setDueAt(''); setPartyId(''); setOpen(false);
      onCreated();
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Failed' });
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button className={`${button} flex items-center gap-1`} onClick={() => setOpen(true)}>
        <Plus className="h-3.5 w-3.5" /> Add action
      </button>
    );
  }
  return (
    <div className="mt-2 rounded-xl border border-card-border p-3">
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Action title" className={input} />
      <div className="mt-2 grid gap-2 sm:grid-cols-3">
        <select value={category} onChange={(e) => setCategory(e.target.value)} className={input} aria-label="Category">
          {CATEGORIES.map((c) => <option key={c} value={c}>{c.replace(/_/g, ' ')}</option>)}
        </select>
        <input type="date" value={dueAt} onChange={(e) => setDueAt(e.target.value)} className={input} aria-label="Due date" />
        <select value={partyId} onChange={(e) => setPartyId(e.target.value)} className={input} aria-label="Responsible party">
          <option value="">Me / unassigned</option>
          {parties.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.role})</option>)}
        </select>
      </div>
      <textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Notes (optional)" rows={2} className={`${input} mt-2`} />
      <div className="mt-2 flex gap-2">
        <button className={button} disabled={busy || !title.trim()} onClick={submit}>
          {busy && <LoaderCircle className="mr-1 inline h-3 w-3 animate-spin" />}Save action
        </button>
        <button className={button} onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}
