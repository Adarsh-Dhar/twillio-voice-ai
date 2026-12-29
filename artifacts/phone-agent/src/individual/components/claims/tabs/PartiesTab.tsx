import { useState } from 'react';
import { LoaderCircle, Phone } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';

const ROLES = ['policyholder', 'insurer', 'tpa', 'hospital', 'doctor', 'adjuster', 'other'];
const input = 'w-full rounded-xl border border-card-border bg-background px-3 py-2 text-sm text-foreground';
const button = 'rounded-full border border-card-border px-3 py-1.5 text-xs disabled:opacity-50';

export function PartiesTab({ claim, reload }: { claim: any; reload: () => void }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: '', role: 'other', phone: '', email: '', organization: '', communicationAllowed: false, emailAllowed: false, smsAllowed: false });
  const [showForm, setShowForm] = useState(false);
  const parties = claim.parties ?? [];

  const api = async (path: string, method: string, body?: object) => {
    setBusy(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/claims/${claim.id}/parties${path}`, {
        method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Failed');
      reload();
      return true;
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Failed' });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const call = async (party: any) => {
    const phone = party.phone ?? party.contact?.phone;
    if (!phone) { toast({ description: 'No phone number on this party.' }); return; }
    if (!window.confirm(`Let ClaimMate call ${party.name} (${phone}) about this claim?`)) return;
    setBusy(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/claims/${claim.id}/calls`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: party.phone, claimPartyId: party.id }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Call failed');
      toast({ description: 'Call started.' });
      reload();
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Call failed' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Parties</h3>
        <button className={button} onClick={() => setShowForm(!showForm)}>Add party</button>
      </div>

      {showForm && (
        <div className="mt-2 rounded-xl border border-card-border p-3">
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Name" className={input} />
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} className={input} aria-label="Role">
              {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
            <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="Phone" className={input} />
            <input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="Email" className={input} />
          </div>
          <input value={form.organization} onChange={(e) => setForm({ ...form, organization: e.target.value })} placeholder="Organization (optional)" className={`${input} mt-2`} />
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.communicationAllowed}
              onChange={(e) => setForm({ ...form, communicationAllowed: e.target.checked })}
            />
            I authorize ClaimMate to call this party about this claim.
          </label>
          <div className="mt-1 flex flex-wrap gap-4 pl-6 text-xs text-muted-foreground">
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={form.emailAllowed} onChange={(e) => setForm({ ...form, emailAllowed: e.target.checked })} />
              May email this party
            </label>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={form.smsAllowed} onChange={(e) => setForm({ ...form, smsAllowed: e.target.checked })} />
              May SMS this party
            </label>
          </div>
          <div className="mt-2 flex gap-2">
            <button className={button} disabled={busy || !form.name.trim()} onClick={async () => {
              if (await api('', 'POST', { ...form, phone: form.phone || undefined, email: form.email || undefined, organization: form.organization || undefined })) {
                setForm({ name: '', role: 'other', phone: '', email: '', organization: '', communicationAllowed: false, emailAllowed: false, smsAllowed: false }); setShowForm(false);
              }
            }}>{busy && <LoaderCircle className="mr-1 inline h-3 w-3 animate-spin" />}Save</button>
            <button className={button} onClick={() => setShowForm(false)}>Cancel</button>
          </div>
        </div>
      )}

      <div className="mt-3 space-y-2">
        {parties.length === 0 && <p className="text-sm text-muted-foreground">No parties yet.</p>}
        {parties.map((p: any) => (
          <div key={p.id} className="rounded-xl border border-card-border p-3 text-sm">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-medium">{p.name} <span className="text-xs text-muted-foreground">({p.role})</span></p>
                <p className="text-xs text-muted-foreground">
                  {[p.organization, p.phone ?? p.contact?.phone, p.email].filter(Boolean).join(' · ') || 'no contact info'}
                  {' · '}
                  <span className={p.communicationAllowed ? 'text-green-700' : 'text-amber-700'}>
                    {p.communicationAllowed ? 'calls authorized' : 'calls not authorized'}
                  </span>
                  {' · '}
                  <span className={p.emailAllowed ? 'text-green-700' : 'text-muted-foreground'}>
                    email {p.emailAllowed ? 'allowed' : 'off'}
                  </span>
                  {' · '}
                  <span className={p.smsAllowed ? 'text-green-700' : 'text-muted-foreground'}>
                    SMS {p.smsAllowed ? 'allowed' : 'off'}
                  </span>
                </p>
              </div>
              <div className="flex gap-1">
                <button
                  className={button}
                  disabled={busy || !p.communicationAllowed}
                  onClick={() => call(p)}
                  title={p.communicationAllowed ? 'Call via ClaimMate' : 'Authorize calls first'}
                ><Phone className="h-3.5 w-3.5" /></button>
                <button
                  className={button}
                  disabled={busy}
                  onClick={() => api(`/${p.id}`, 'PATCH', { communicationAllowed: !p.communicationAllowed })}
                  title={p.communicationAllowed ? 'Revoke call authorization' : 'Authorize calls'}
                >{p.communicationAllowed ? 'Revoke calls' : 'Authorize calls'}</button>
                <button
                  className={button}
                  disabled={busy}
                  onClick={() => api(`/${p.id}`, 'PATCH', { emailAllowed: !p.emailAllowed })}
                  title={p.emailAllowed ? 'Revoke email permission' : 'Allow email'}
                >{p.emailAllowed ? 'Revoke email' : 'Allow email'}</button>
                <button
                  className={button}
                  disabled={busy}
                  onClick={() => api(`/${p.id}`, 'PATCH', { smsAllowed: !p.smsAllowed })}
                  title={p.smsAllowed ? 'Revoke SMS permission' : 'Allow SMS'}
                >{p.smsAllowed ? 'Revoke SMS' : 'Allow SMS'}</button>
                <button className={button} disabled={busy} onClick={async () => { if (window.confirm(`Remove ${p.name} from this claim?`)) await api(`/${p.id}`, 'DELETE'); }}>Remove</button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
