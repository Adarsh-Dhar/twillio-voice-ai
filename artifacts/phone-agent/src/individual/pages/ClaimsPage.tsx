import { useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { fetchContacts } from '@/lib/api/contacts';
import { AppLayout } from '@/individual/components/layout';
import { useSharedState } from '@/hooks/useSharedState';

interface Claim {
  id: string; contactId: string; claimNumber: string | null; claimType: string | null; status: string;
  nextAction: string | null; nextActionDate: string | null; contact: { name: string | null };
}

export function ClaimsPage() {
  const { prefsOpen, setPrefsOpen, currentDate } = useSharedState();
  const [claims, setClaims] = useState<Claim[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [archived, setArchived] = useState(false);
  const [, navigate] = useLocation();
  const [contacts, setContacts] = useState<{ id: string; name: string }[]>([]);
  const [draft, setDraft] = useState({ contactId: '', claimNumber: '', policyNumber: '', claimType: '' });
  const create = async () => {
    const res = await apiFetch(`${API_BASE_URL}/claims`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft) });
    if (res.ok) navigate(`/claims/${(await res.json()).id}`);
    else setFailed(true);
  };
  useEffect(() => {
    fetchContacts().then((c) => setContacts(c.map((x) => ({ id: x.id, name: x.name ?? 'Unnamed' })))).catch(() => setFailed(true));
    apiFetch(`${API_BASE_URL}/claims${archived ? '?archived=1' : ''}`)
      .then((r) => { if (!r.ok) throw new Error(); return r.json(); })
      .then(setClaims).catch(() => setFailed(true));
  }, [archived]);
  return (
    <AppLayout title="Claims" onPrefsOpen={() => setPrefsOpen(true)} currentDate={currentDate} prefsOpen={prefsOpen} onPrefsClose={() => setPrefsOpen(false)}>
    <div className="mx-auto max-w-3xl p-5">
      <h1 className="text-xl font-bold">My claims</h1>
      {failed && <p className="mt-3 text-sm">Something went wrong. Refresh and try again.</p>}
      {claims?.length === 0 && <p className="mt-3 text-sm">No claims yet. Start one below.</p>}
      <div className="mt-4 flex flex-wrap gap-2 text-sm">
        <select aria-label="Insurer" value={draft.contactId} onChange={(e) => setDraft({ ...draft, contactId: e.target.value })} className="rounded-xl border border-card-border bg-background px-3 py-2">
          <option value="">Choose insurer</option>
          {contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select aria-label="Claim type" value={draft.claimType} onChange={(e) => setDraft({ ...draft, claimType: e.target.value })} className="rounded-xl border border-card-border bg-background px-3 py-2">
          <option value="">Claim type</option><option value="cashless">Cashless</option><option value="reimbursement">Reimbursement</option>
        </select>
        {(['policyNumber', 'claimNumber'] as const).map((k) => (
          <input key={k} aria-label={k} placeholder={k === 'claimNumber' ? 'Claim number' : 'Policy number'} value={draft[k]} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} className="rounded-xl border border-card-border bg-background px-3 py-2" />
        ))}
        <button onClick={create} disabled={!draft.contactId} className="rounded-full border border-card-border px-4 py-2 disabled:opacity-50">New claim</button>
        <Link href="/contacts" className="self-center underline">Add an insurer</Link>
      </div>
      <button className="mt-3 text-xs underline" onClick={() => setArchived(!archived)}>{archived ? 'Show active claims' : 'Show archived claims'}</button>
      {claims?.map((c) => (
        <Link key={c.id} href={`/claims/${c.id}`} className="mt-3 block rounded-[22px] border border-card-border bg-card p-4 text-sm">
          <b>{c.contact.name}</b> · {c.claimType || 'Claim'} {c.claimNumber}
          <span className="block">Status: {c.status}</span>
          {c.nextAction && <span className="block text-muted-foreground">Next: {c.nextAction} {c.nextActionDate}</span>}
        </Link>
      ))}
    </div>
    </AppLayout>
  );
}
