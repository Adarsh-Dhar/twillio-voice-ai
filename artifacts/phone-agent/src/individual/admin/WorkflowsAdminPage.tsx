import { useCallback, useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';

const CLAIM_TYPES = ['', 'medical', 'motor', 'travel', 'life', 'property', 'other'];
const emptyStep = { stepCode: '', name: '', sequence: 1, triggerType: 'manual', slaHours: '' };

export function WorkflowsAdminPage() {
  const { toast } = useToast();
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', claimType: '', jurisdiction: '', policyProduct: '', publish: false, steps: [emptyStep] });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/admin/workflows`);
      if (res.ok) setRows(await res.json());
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const act = async (id: string, action: 'publish' | 'new-version' | 'retire') => {
    const res = await apiFetch(`${API_BASE_URL}/admin/workflows/${id}/${action}`, { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { toast({ variant: 'destructive', description: data.error || 'Failed' }); return; }
    toast({ description: `Workflow ${action === 'new-version' ? 'version created' : action + 'd'}.` });
    load();
  };

  const setStep = (i: number, patch: Partial<typeof emptyStep>) =>
    setForm((f) => ({ ...f, steps: f.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));

  const create = async () => {
    const steps = form.steps
      .filter((s) => s.stepCode.trim() && s.name.trim())
      .map((s, i) => ({
        stepCode: s.stepCode.trim(),
        name: s.name.trim(),
        sequence: i + 1,
        triggerType: s.triggerType || 'manual',
        slaHours: s.slaHours ? Number(s.slaHours) : null,
      }));
    if (!form.name.trim() || !steps.length) {
      toast({ variant: 'destructive', description: 'Name and at least one step (code + name) are required.' });
      return;
    }
    const res = await apiFetch(`${API_BASE_URL}/admin/workflows`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: form.name.trim(), claimType: form.claimType || undefined,
        jurisdiction: form.jurisdiction || undefined, policyProduct: form.policyProduct || undefined,
        steps, publish: form.publish,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { toast({ variant: 'destructive', description: data.error || 'Failed' }); return; }
    toast({ description: form.publish ? 'Workflow published.' : 'Draft created.' });
    setOpen(false);
    setForm({ name: '', claimType: '', jurisdiction: '', policyProduct: '', publish: false, steps: [emptyStep] });
    load();
  };

  return (
    <div>
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Workflow templates</h1>
        <button onClick={() => setOpen(!open)} className="rounded-full bg-primary px-3 py-1.5 text-xs text-primary-foreground">{open ? 'Close' : '+ New workflow'}</button>
      </div>

      {open && (
        <div className="mt-3 space-y-2 rounded-xl border border-card-border p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <input className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" placeholder="Workflow name *" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <select className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" value={form.claimType} onChange={(e) => setForm({ ...form, claimType: e.target.value })}>
              {CLAIM_TYPES.map((c) => <option key={c} value={c}>{c || 'All claim types'}</option>)}
            </select>
            <input className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" placeholder="Jurisdiction" value={form.jurisdiction} onChange={(e) => setForm({ ...form, jurisdiction: e.target.value })} />
            <input className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" placeholder="Policy product" value={form.policyProduct} onChange={(e) => setForm({ ...form, policyProduct: e.target.value })} />
          </div>

          <p className="text-xs font-semibold">Steps</p>
          {form.steps.map((s, i) => (
            <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1fr_120px_100px_auto]">
              <input className="rounded-lg border border-card-border bg-background px-2 py-1.5 text-xs" placeholder="stepCode" value={s.stepCode} onChange={(e) => setStep(i, { stepCode: e.target.value })} />
              <input className="rounded-lg border border-card-border bg-background px-2 py-1.5 text-xs" placeholder="Step name" value={s.name} onChange={(e) => setStep(i, { name: e.target.value })} />
              <select className="rounded-lg border border-card-border bg-background px-2 py-1.5 text-xs" value={s.triggerType} onChange={(e) => setStep(i, { triggerType: e.target.value })}>
                {['manual', 'status', 'event', 'timer', 'condition'].map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <input className="rounded-lg border border-card-border bg-background px-2 py-1.5 text-xs" placeholder="SLA hrs" type="number" value={s.slaHours} onChange={(e) => setStep(i, { slaHours: e.target.value })} />
              <button onClick={() => setForm((f) => ({ ...f, steps: f.steps.filter((_, j) => j !== i) }))} className="text-xs text-red-600 underline">Remove</button>
            </div>
          ))}
          <button onClick={() => setForm((f) => ({ ...f, steps: [...f.steps, { ...emptyStep, sequence: f.steps.length + 1 }] }))} className="text-xs underline">+ Add step</button>

          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={form.publish} onChange={(e) => setForm({ ...form, publish: e.target.checked })} /> Publish immediately</label>
          <button onClick={create} className="rounded-full bg-primary px-3 py-1.5 text-xs text-primary-foreground">Create</button>
        </div>
      )}

      {loading ? <div className="flex justify-center py-10"><LoaderCircle className="h-5 w-5 animate-spin" /></div> : (
        <div className="mt-4 space-y-2">
          {rows.map((w: any) => (
            <div key={w.id} className="rounded-xl border border-card-border p-3">
              <div className="flex items-center justify-between">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{w.name} · v{w.version} · {w.status}</p>
                  <p className="text-xs text-muted-foreground">
                    {w.claimType ?? 'all claim types'} · {w.steps?.length ?? 0} steps · {w._count?.instances ?? 0} instances
                  </p>
                </div>
                <div className="flex gap-2">
                  {w.status === 'draft' && <button onClick={() => act(w.id, 'publish')} className="rounded-full border border-card-border px-2 py-0.5 text-xs">Publish</button>}
                  {w.status === 'active' && <button onClick={() => act(w.id, 'new-version')} className="rounded-full border border-card-border px-2 py-0.5 text-xs">New version</button>}
                  {w.status !== 'retired' && <button onClick={() => act(w.id, 'retire')} className="rounded-full border border-card-border px-2 py-0.5 text-xs text-red-600">Retire</button>}
                </div>
              </div>
              <ol className="mt-2 space-y-0.5">
                {(w.steps ?? []).map((s: any) => (
                  <li key={s.id ?? s.stepCode} className="text-xs text-muted-foreground">
                    {s.sequence}. {s.name} <span className="text-[10px]">({s.stepCode} · {s.triggerType}{s.slaHours ? ` · SLA ${s.slaHours}h` : ''})</span>
                  </li>
                ))}
              </ol>
            </div>
          ))}
          {!rows.length && <p className="text-sm text-muted-foreground">No workflow definitions yet.</p>}
        </div>
      )}
    </div>
  );
}
