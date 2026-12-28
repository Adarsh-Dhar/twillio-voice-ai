import { useEffect, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';

const TYPES = ['rejection', 'partial_settlement', 'delay', 'other'];
const input = 'w-full rounded-xl border border-card-border bg-background px-3 py-2 text-sm text-foreground';
const button = 'rounded-full border border-card-border px-3 py-1.5 text-xs disabled:opacity-50';
const money = (v: any, c?: string | null) => v == null ? '—' : `${c ?? ''} ${Number(v).toLocaleString()}`.trim();

interface LineItem { id: string; description: string; quantity?: any; claimedAmount: any; approvedAmount: any; deductionReason?: string | null }
interface AppealDraft { id: string; version: number; content: string; createdBy: string; status: string; createdAt: string }

function DisputeDetail({ claimId, dispute, onChanged }: { claimId: string; dispute: any; onChanged: () => void }) {
  const { toast } = useToast();
  const [detail, setDetail] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<AppealDraft | null>(null);
  const [edit, setEdit] = useState('');
  const [analysis, setAnalysis] = useState<any>(null);

  const load = () => apiFetch(`${API_BASE_URL}/claims/${claimId}/disputes/${dispute.id}`).then((r) => (r.ok ? r.json() : null)).then(setDetail).catch(() => {});
  useEffect(() => { void load(); }, [dispute.id]);

  const call = async (path: string, method: string, body?: object) => {
    setBusy(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/claims/${claimId}/disputes/${dispute.id}${path}`, {
        method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Failed');
      return res.json().catch(() => null);
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Failed' });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const analyze = async () => {
    const result = await call('/analyze', 'POST');
    if (result) { setAnalysis(result); void load(); }
  };

  const generateAppeal = async () => {
    const d = await call('/appeals', 'POST', { analysis });
    if (d) { setDraft(d); setEdit(d.content); }
  };

  const saveDraft = async () => {
    if (!draft) return;
    const res = await apiFetch(`${API_BASE_URL}/claims/${claimId}/disputes/${dispute.id}/appeals/${draft.id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: edit }),
    });
    if (res.ok) toast({ description: 'Appeal draft saved.' });
    else toast({ variant: 'destructive', description: 'Save failed' });
  };

  const lineItems: LineItem[] = detail?.lineItems ?? [];
  const appeals: AppealDraft[] = detail?.appeals ?? [];
  const d = detail ?? dispute;

  return (
    <div className="mt-3 rounded-xl border border-card-border p-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="rounded-full bg-muted px-2 py-0.5">{d.type.replace(/_/g, ' ')}</span>
        <span className="rounded-full bg-muted px-2 py-0.5">{d.status}</span>
        {d.deadlineAt && <span>deadline {new Date(d.deadlineAt).toLocaleDateString()}</span>}
        <span>claimed {money(d.claimedAmount, d.currency)} · offered {money(d.offeredAmount, d.currency)} · disputed {money(d.disputedAmount, d.currency)}</span>
      </div>
      {d.insurerReason && <p className="mt-2 text-sm"><b>Insurer reason:</b> {d.insurerReason}</p>}
      {d.policyClause && <p className="mt-1 text-xs text-muted-foreground">Clause: {d.policyClause.title ?? d.policyClause.clauseText?.slice(0, 120)}</p>}

      <div className="mt-2 flex flex-wrap gap-2">
        <button className={button} disabled={busy} onClick={analyze}>{busy && <LoaderCircle className="mr-1 inline h-3 w-3 animate-spin" />}Analyze rejection</button>
        <button className={button} disabled={busy} onClick={generateAppeal}>Generate appeal draft</button>
      </div>

      {analysis && (
        <div className="mt-3 rounded-lg bg-muted/50 p-3 text-sm">
          <p><b>Reason:</b> {analysis.reason}</p>
          {analysis.statedPolicyClause && <p className="mt-1"><b>Stated clause:</b> {analysis.statedPolicyClause}</p>}
          {analysis.supportingEvidence?.length > 0 && <p className="mt-1"><b>Supporting evidence:</b> {analysis.supportingEvidence.join('; ')}</p>}
          {analysis.missingEvidence?.length > 0 && <p className="mt-1"><b>Missing evidence:</b> {analysis.missingEvidence.join('; ')}</p>}
          {analysis.questionsForInsurer?.length > 0 && <p className="mt-1"><b>Questions for insurer:</b> {analysis.questionsForInsurer.join('; ')}</p>}
          {analysis.possibleResponse?.length > 0 && <p className="mt-1"><b>Possible response:</b> {analysis.possibleResponse.join('; ')}</p>}
          {analysis.settlementItems?.length > 0 && (
            <table className="mt-2 w-full text-xs">
              <thead><tr className="text-left text-muted-foreground"><th>Description</th><th>Claimed</th><th>Approved</th><th>Deduction</th></tr></thead>
              <tbody>
                {analysis.settlementItems.map((it: any, i: number) => (
                  <tr key={i} className="border-t border-card-border">
                    <td className="py-1">{it.description}</td><td>{it.claimedAmount}</td><td>{it.approvedAmount}</td><td>{it.deductionReason ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {analysis.settlementItems?.length > 0 && (
            <button className={`${button} mt-2`} disabled={busy} onClick={async () => {
              await call('/line-items', 'POST', { items: analysis.settlementItems });
              void load(); onChanged();
            }}>Save line items</button>
          )}
        </div>
      )}

      {lineItems.length > 0 && (
        <div className="mt-3">
          <h5 className="text-xs font-semibold uppercase text-muted-foreground">Settlement line items</h5>
          <table className="mt-1 w-full text-xs">
            <thead><tr className="text-left text-muted-foreground"><th>Description</th><th>Claimed</th><th>Approved</th><th>Deduction</th></tr></thead>
            <tbody>
              {lineItems.map((it) => (
                <tr key={it.id} className="border-t border-card-border">
                  <td className="py-1">{it.description}</td><td>{Number(it.claimedAmount).toLocaleString()}</td><td>{Number(it.approvedAmount).toLocaleString()}</td><td>{it.deductionReason ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {draft && (
        <div className="mt-3">
          <h5 className="text-xs font-semibold uppercase text-muted-foreground">Appeal draft v{draft.version} ({draft.status})</h5>
          <textarea value={edit} onChange={(e) => setEdit(e.target.value)} rows={10} className={`${input} mt-1 font-mono text-xs`} />
          <button className={`${button} mt-2`} onClick={saveDraft}>Save draft</button>
        </div>
      )}

      {appeals.length > 0 && (
        <div className="mt-3">
          <h5 className="text-xs font-semibold uppercase text-muted-foreground">Appeal history</h5>
          <ul className="mt-1 space-y-1 text-xs">
            {appeals.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-2">
                <span>v{a.version} · {a.createdBy === 'ai' ? 'AI' : 'you'} · {a.status} · {new Date(a.createdAt).toLocaleDateString()}</span>
                <button className="underline" onClick={() => { setDraft(a); setEdit(a.content); }}>open</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function LegacyAppealEditor({ claim, analysis, send, busy }: { claim: any; analysis: any; send: (p: string, m: string, b?: object) => Promise<boolean>; busy: boolean }) {
  const [text, setText] = useState(analysis?.appealDraft ?? '');
  const [ai, setAi] = useState<string | null>(analysis?.appealDraftAi ?? null);
  const [edited, setEdited] = useState(!!analysis?.appealDraftEdited);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const a = analysis;
  if (!(a?.appealDraft || text || ai)) return null;
  return (
    <div className="mt-4 rounded-xl border border-card-border p-3">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">Appeal draft (legacy, review before sending)</h4>
        <span className="text-xs text-muted-foreground">{edited ? 'Edited by you — saved' : ai ? 'AI-generated' : ''}</span>
      </div>
      <textarea value={text} onChange={(e) => { setText(e.target.value); setDirty(true); }} rows={8} className={`${input} mt-1`} />
      <div className="mt-2 flex gap-2">
        <button className={button} disabled={busy || !dirty} onClick={async () => {
          if (await send('/appeal', 'PUT', { text })) { setDirty(false); setEdited(ai !== null && text !== ai); }
        }}>Save appeal draft</button>
        {edited && ai && (
          <button className={button} disabled={busy} onClick={async () => {
            if (await send('/appeal', 'PUT', { revert: true })) { setText(ai); setEdited(false); setDirty(false); }
          }}>Restore AI draft</button>
        )}
      </div>
    </div>
  );
}

export function DisputesTab({ claim, reload, send, busy }: { claim: any; reload: () => void; send: (p: string, m: string, b?: object) => Promise<boolean>; busy: boolean }) {
  const { toast } = useToast();
  const [showForm, setShowForm] = useState(false);
  const [formBusy, setFormBusy] = useState(false);
  const [form, setForm] = useState({ type: 'rejection', insurerReason: '', claimedAmount: '', offeredAmount: '', deadlineAt: '' });
  const disputes = claim.disputes ?? [];

  const create = async () => {
    setFormBusy(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/claims/${claim.id}/disputes`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, claimedAmount: form.claimedAmount || undefined, offeredAmount: form.offeredAmount || undefined, deadlineAt: form.deadlineAt || undefined }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Failed');
      setShowForm(false); reload();
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Failed' });
    } finally {
      setFormBusy(false);
    }
  };

  return (
    <div>
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Disputes & settlements</h3>
        <button className={button} onClick={() => setShowForm(!showForm)}>Record dispute</button>
      </div>
      {showForm && (
        <div className="mt-2 rounded-xl border border-card-border p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} className={input} aria-label="Type">
              {TYPES.map((t) => <option key={t} value={t}>{t.replace(/_/g, ' ')}</option>)}
            </select>
            <input type="date" value={form.deadlineAt} onChange={(e) => setForm({ ...form, deadlineAt: e.target.value })} className={input} aria-label="Deadline" />
            <input value={form.claimedAmount} onChange={(e) => setForm({ ...form, claimedAmount: e.target.value })} placeholder="Claimed amount" className={input} />
            <input value={form.offeredAmount} onChange={(e) => setForm({ ...form, offeredAmount: e.target.value })} placeholder="Offered amount" className={input} />
          </div>
          <textarea value={form.insurerReason} onChange={(e) => setForm({ ...form, insurerReason: e.target.value })} placeholder="Insurer's stated reason" rows={3} className={`${input} mt-2`} />
          <div className="mt-2 flex gap-2">
            <button className={button} disabled={formBusy} onClick={create}>{formBusy && <LoaderCircle className="mr-1 inline h-3 w-3 animate-spin" />}Save dispute</button>
            <button className={button} onClick={() => setShowForm(false)}>Cancel</button>
          </div>
        </div>
      )}
      {disputes.length === 0 && <p className="mt-2 text-sm text-muted-foreground">No disputes recorded.</p>}
      {disputes.map((d: any) => <DisputeDetail key={d.id} claimId={claim.id} dispute={d} onChanged={reload} />)}
      <LegacyAppealEditor claim={claim} analysis={claim.analysis} send={send} busy={busy} />
    </div>
  );
}
