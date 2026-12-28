import { useCallback, useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';

const CLAIM_TYPES = ['', 'medical', 'motor', 'travel', 'life', 'property', 'other'];

export function ReadinessTemplatesAdminPage() {
  const { toast } = useToast();
  const [rows, setRows] = useState<any[]>([]);
  const [insurers, setInsurers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ claimType: '', jurisdiction: '', insurerDirectoryId: '', policyProduct: '', requirements: '', publish: false });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [t, i] = await Promise.all([
        apiFetch(`${API_BASE_URL}/admin/readiness/templates`),
        apiFetch(`${API_BASE_URL}/admin/insurers`),
      ]);
      if (t.ok) setRows(await t.json());
      if (i.ok) setInsurers(await i.json());
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const act = async (id: string, action: 'publish' | 'new-version' | 'retire') => {
    const res = await apiFetch(`${API_BASE_URL}/admin/readiness/templates/${id}/${action}`, { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { toast({ variant: 'destructive', description: data.error || 'Failed' }); return; }
    toast({ description: `Template ${action === 'new-version' ? 'version created' : action + 'd'}.` });
    load();
  };

  const create = async () => {
    let requirements: any[];
    try {
      requirements = JSON.parse(form.requirements);
    } catch {
      toast({ variant: 'destructive', description: 'Requirements must be valid JSON: [{code,title,category,severity}]' });
      return;
    }
    const res = await apiFetch(`${API_BASE_URL}/admin/readiness/templates`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        claimType: form.claimType || undefined,
        jurisdiction: form.jurisdiction || undefined,
        insurerDirectoryId: form.insurerDirectoryId || undefined,
        policyProduct: form.policyProduct || undefined,
        requirements,
        publish: form.publish,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { toast({ variant: 'destructive', description: data.error || 'Failed' }); return; }
    toast({ description: form.publish ? 'Template published.' : 'Draft created.' });
    setOpen(false);
    load();
  };

  return (
    <div>
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Readiness templates</h1>
        <button onClick={() => setOpen(!open)} className="rounded-full bg-primary px-3 py-1.5 text-xs text-primary-foreground">{open ? 'Close' : '+ New template'}</button>
      </div>

      {open && (
        <div className="mt-3 space-y-2 rounded-xl border border-card-border p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <select className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" value={form.claimType} onChange={(e) => setForm({ ...form, claimType: e.target.value })}>
              {CLAIM_TYPES.map((c) => <option key={c} value={c}>{c || 'All claim types'}</option>)}
            </select>
            <input className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" placeholder="Jurisdiction" value={form.jurisdiction} onChange={(e) => setForm({ ...form, jurisdiction: e.target.value })} />
            <select className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" value={form.insurerDirectoryId} onChange={(e) => setForm({ ...form, insurerDirectoryId: e.target.value })}>
              <option value="">All insurers</option>
              {insurers.map((i: any) => <option key={i.id} value={i.id}>{i.displayName ?? i.legalName}</option>)}
            </select>
            <input className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" placeholder="Policy product" value={form.policyProduct} onChange={(e) => setForm({ ...form, policyProduct: e.target.value })} />
          </div>
          <textarea
            className="h-28 w-full rounded-lg border border-card-border bg-background px-3 py-1.5 font-mono text-[11px]"
            placeholder='[{"code":"POLICY_COPY","title":"Policy copy","category":"policy","severity":"blocker"}]'
            value={form.requirements}
            onChange={(e) => setForm({ ...form, requirements: e.target.value })}
          />
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={form.publish} onChange={(e) => setForm({ ...form, publish: e.target.checked })} /> Publish immediately (retires other active versions in scope)</label>
          <button onClick={create} className="rounded-full bg-primary px-3 py-1.5 text-xs text-primary-foreground">Create</button>
        </div>
      )}

      {loading ? <div className="flex justify-center py-10"><LoaderCircle className="h-5 w-5 animate-spin" /></div> : (
        <div className="mt-4 space-y-1">
          {rows.map((t: any) => (
            <div key={t.id} className="flex items-center justify-between rounded-xl border border-card-border px-3 py-2 text-xs">
              <div className="min-w-0">
                <p className="font-medium">
                  {t.claimType ?? 'all'} · v{t.version} · {t.status}
                  {t.insurerDirectory && <span className="ml-1 text-muted-foreground">· {t.insurerDirectory.displayName ?? t.insurerDirectory.legalName}</span>}
                </p>
                <p className="text-muted-foreground">
                  {Array.isArray(t.requirements) ? t.requirements.length : 0} requirements
                  {t.jurisdiction && ` · ${t.jurisdiction}`}
                  {t._count && ` · ${t._count.assessments} assessments`}
                </p>
              </div>
              <div className="flex gap-2">
                {t.status === 'draft' && <button onClick={() => act(t.id, 'publish')} className="rounded-full border border-card-border px-2 py-0.5">Publish</button>}
                {t.status === 'active' && <button onClick={() => act(t.id, 'new-version')} className="rounded-full border border-card-border px-2 py-0.5">New version</button>}
                {t.status !== 'retired' && <button onClick={() => act(t.id, 'retire')} className="rounded-full border border-card-border px-2 py-0.5 text-red-600">Retire</button>}
              </div>
            </div>
          ))}
          {!rows.length && <p className="text-sm text-muted-foreground">No templates yet — the default readiness rules apply until one is published.</p>}
        </div>
      )}
    </div>
  );
}
