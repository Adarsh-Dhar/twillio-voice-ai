import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { LoaderCircle } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { fetchContacts } from '@/lib/api/contacts';
import { AppLayout } from '@/individual/components/layout';
import { useSharedState } from '@/hooks/useSharedState';
import { useToast } from '@/hooks/use-toast';

const TYPES = ['health', 'life', 'motor', 'home', 'travel', 'other'];
const STATUSES = ['active', 'expired', 'lapsed', 'pending'];
const input = 'rounded-xl border border-card-border bg-background px-3 py-2 text-sm';
const button = 'rounded-full border border-card-border px-4 py-2 text-sm disabled:opacity-50';

export function PoliciesPage() {
  const { prefsOpen, setPrefsOpen, currentDate } = useSharedState();
  const { toast } = useToast();
  const [policies, setPolicies] = useState<any[] | null>(null);
  const [contacts, setContacts] = useState<{ id: string; name: string }[]>([]);
  const [failed, setFailed] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ insurerContactId: '', policyNumber: '', policyType: 'health', policyholderName: '', effectiveFrom: '', effectiveTo: '', sumInsured: '', currency: 'INR', status: 'active' });

  const load = () => apiFetch(`${API_BASE_URL}/policies`).then((r) => (r.ok ? r.json() : Promise.reject())).then(setPolicies).catch(() => setFailed(true));
  useEffect(() => {
    void load();
    fetchContacts().then((c) => setContacts(c.map((x) => ({ id: x.id, name: x.name ?? 'Unnamed' })))).catch(() => {});
  }, []);

  const create = async () => {
    setBusy(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/policies`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, sumInsured: form.sumInsured || undefined, effectiveFrom: form.effectiveFrom || undefined, effectiveTo: form.effectiveTo || undefined }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Failed');
      setShowForm(false); setForm({ ...form, policyNumber: '', policyholderName: '', sumInsured: '' });
      void load();
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Failed' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppLayout title="Policies" onPrefsOpen={() => setPrefsOpen(true)} currentDate={currentDate} prefsOpen={prefsOpen} onPrefsClose={() => setPrefsOpen(false)}>
      <div className="mx-auto max-w-3xl p-5">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-bold">Insurance policies</h1>
          <button className={button} onClick={() => setShowForm(!showForm)}>Add policy</button>
        </div>
        {failed && <p className="mt-3 text-sm">Something went wrong. Refresh and try again.</p>}
        {policies?.length === 0 && <p className="mt-3 text-sm">No policies yet.</p>}

        {showForm && (
          <div className="mt-3 rounded-[22px] border border-card-border bg-card p-4">
            <div className="grid gap-2 sm:grid-cols-2">
              <select value={form.insurerContactId} onChange={(e) => setForm({ ...form, insurerContactId: e.target.value })} className={input} aria-label="Insurer">
                <option value="">Choose insurer</option>
                {contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <select value={form.policyType} onChange={(e) => setForm({ ...form, policyType: e.target.value })} className={input} aria-label="Type">
                {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <input value={form.policyNumber} onChange={(e) => setForm({ ...form, policyNumber: e.target.value })} placeholder="Policy number" className={input} />
              <input value={form.policyholderName} onChange={(e) => setForm({ ...form, policyholderName: e.target.value })} placeholder="Policyholder name" className={input} />
              <input type="date" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} className={input} aria-label="Effective from" />
              <input type="date" value={form.effectiveTo} onChange={(e) => setForm({ ...form, effectiveTo: e.target.value })} className={input} aria-label="Effective to" />
              <input value={form.sumInsured} onChange={(e) => setForm({ ...form, sumInsured: e.target.value })} placeholder="Sum insured" className={input} />
              <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })} className={input} aria-label="Status">
                {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div className="mt-2 flex gap-2">
              <button className={button} disabled={busy || !form.insurerContactId} onClick={create}>
                {busy && <LoaderCircle className="mr-1 inline h-3 w-3 animate-spin" />}Save policy
              </button>
              <button className={button} onClick={() => setShowForm(false)}>Cancel</button>
            </div>
          </div>
        )}

        {policies?.map((p) => (
          <Link key={p.id} href={`/policies/${p.id}`} className="mt-3 block rounded-[22px] border border-card-border bg-card p-4 text-sm">
            <b>{p.insurerContact?.name ?? 'Insurer'}</b> · {p.policyType ?? 'policy'} {p.policyNumber && `· ${p.policyNumber}`}
            <span className="block text-muted-foreground">
              {p.status} · {p._count.claims} claim{p._count.claims === 1 ? '' : 's'} · {p._count.documents} doc{p._count.documents === 1 ? '' : 's'} · {p._count.clauses} clauses
            </span>
          </Link>
        ))}
      </div>
    </AppLayout>
  );
}
