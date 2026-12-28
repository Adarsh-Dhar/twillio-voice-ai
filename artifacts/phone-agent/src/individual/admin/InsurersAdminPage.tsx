import { useCallback, useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';

export function InsurersAdminPage() {
  const { toast } = useToast();
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState({ legalName: '', displayName: '', jurisdiction: '', organizationCode: '', website: '' });
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/admin/insurers`);
      if (res.ok) setRows(await res.json());
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const create = async () => {
    if (!form.legalName.trim()) return;
    const res = await apiFetch(`${API_BASE_URL}/admin/insurers`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { toast({ variant: 'destructive', description: data.error || 'Failed' }); return; }
    toast({ description: 'Insurer created.' });
    setForm({ legalName: '', displayName: '', jurisdiction: '', organizationCode: '', website: '' });
    setOpen(false);
    load();
  };

  const retire = async (id: string) => {
    const res = await apiFetch(`${API_BASE_URL}/admin/insurers/${id}/retire`, { method: 'POST' });
    if (res.ok) { toast({ description: 'Insurer retired.' }); load(); }
    else toast({ variant: 'destructive', description: 'Retire failed' });
  };

  return (
    <div>
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Insurer directory</h1>
        <button onClick={() => setOpen(!open)} className="rounded-full bg-primary px-3 py-1.5 text-xs text-primary-foreground">{open ? 'Close' : '+ Add insurer'}</button>
      </div>

      {open && (
        <div className="mt-3 grid gap-2 rounded-xl border border-card-border p-3 sm:grid-cols-2">
          <input className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" placeholder="Legal name *" value={form.legalName} onChange={(e) => setForm({ ...form, legalName: e.target.value })} />
          <input className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" placeholder="Display name" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} />
          <input className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" placeholder="Jurisdiction" value={form.jurisdiction} onChange={(e) => setForm({ ...form, jurisdiction: e.target.value })} />
          <input className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs" placeholder="Organization code" value={form.organizationCode} onChange={(e) => setForm({ ...form, organizationCode: e.target.value })} />
          <input className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs sm:col-span-2" placeholder="Website" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} />
          <button onClick={create} className="rounded-full bg-primary px-3 py-1.5 text-xs text-primary-foreground sm:col-span-2">Create insurer</button>
        </div>
      )}

      {loading ? <div className="flex justify-center py-10"><LoaderCircle className="h-5 w-5 animate-spin" /></div> : (
        <div className="mt-4 overflow-x-auto rounded-xl border border-card-border">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-card-border text-left text-muted-foreground">
                <th className="px-3 py-2">Name</th><th className="px-3 py-2">Jurisdiction</th><th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Integrations</th><th className="px-3 py-2">Policies</th><th className="px-3 py-2">Templates</th><th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((i: any) => (
                <tr key={i.id} className="border-b border-card-border last:border-0">
                  <td className="px-3 py-2 font-medium">{i.displayName ?? i.legalName}<span className="block text-[10px] text-muted-foreground">{i.legalName}</span></td>
                  <td className="px-3 py-2">{i.jurisdiction ?? '—'}</td>
                  <td className="px-3 py-2">{i.status}</td>
                  <td className="px-3 py-2">{i._count?.integrations ?? 0}</td>
                  <td className="px-3 py-2">{i._count?.policies ?? 0}</td>
                  <td className="px-3 py-2">{i._count?.readinessTemplates ?? 0}</td>
                  <td className="px-3 py-2">{i.status === 'active' && <button onClick={() => retire(i.id)} className="text-red-600 underline">Retire</button>}</td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">No insurers yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
