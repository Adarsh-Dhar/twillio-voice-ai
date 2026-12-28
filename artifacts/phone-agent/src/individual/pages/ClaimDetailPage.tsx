import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'wouter';
import { LoaderCircle } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { AppLayout } from '@/individual/components/layout';
import { useSharedState } from '@/hooks/useSharedState';

interface Analysis {
  summary: string; rejectionReason: string | null;
  documents?: { file: string; type: string }[];
  clauses: { file: string; quote: string; meaning: string; page?: number | null; verified?: boolean | null }[];
  missingDocuments: string[]; deadlines: string[];
  claimedAmount: string | null; offeredAmount: string | null;
  differences: string[]; questionsForInsurer: string[];
  appealDraft: string | null; appealDraftEdited?: boolean; appealDraftAi?: string | null;
  nextSteps: string[]; skipped?: string[];
}

function Section({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div className="mt-4">
      <h4 className="text-sm font-semibold">{title}</h4>
      <ul className="mt-1 list-disc pl-5 text-sm">{items.map((t, i) => <li key={i}>{t}</li>)}</ul>
    </div>
  );
}

const STATUSES = ['open', 'submitted', 'under_review', 'documents_requested', 'approved', 'partially_approved', 'rejected', 'paid', 'closed'];
const FIELDS = [['claimNumber', 'Claim number'], ['policyNumber', 'Policy number'], ['policyholder', 'Policyholder'], ['reference', 'Reference number'], ['representative', 'Representative'], ['explanation', 'Insurer explanation'], ['missingDocuments', 'Documents still needed'], ['claimAmount', 'Claim amount'], ['settlementAmount', 'Settlement amount'], ['nextAction', 'Next action'], ['nextActionDate', 'Next action date']];
const UPDATE_FIELDS = ['status', 'explanation', 'representative', 'reference', 'missingDocuments', 'nextAction', 'nextActionDate', 'settlementAmount'];
const input = 'w-full rounded-xl border border-card-border bg-background px-3 py-2 text-sm text-foreground';
const button = 'rounded-full border border-card-border px-4 py-2 text-sm disabled:opacity-50';

export function ClaimDetailPage() {
  const { prefsOpen, setPrefsOpen, currentDate } = useSharedState();
  const { claimId } = useParams<{ claimId: string }>();
  const url = `${API_BASE_URL}/claims/${claimId}`;
  const { toast } = useToast();
  const [claim, setClaim] = useState<any>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [language, setLanguage] = useState('auto');
  const [ivr, setIvr] = useState('');
  const [appealText, setAppealText] = useState('');
  const [appealAi, setAppealAi] = useState<string | null>(null);
  const [appealEdited, setAppealEdited] = useState(false);
  const [appealDirty, setAppealDirty] = useState(false);
  const appealDirtyRef = useRef(false);
  appealDirtyRef.current = appealDirty;

  const openDocument = async (file: { id: string; filename: string }, page?: number | null) => {
    const isPdf = /\.pdf$/i.test(file.filename);
    const tab = isPdf ? window.open('', '_blank') : null; // open now, before await, to avoid popup blocking
    const res = await apiFetch(`${url}/documents/${file.id}`);
    if (!res.ok) { tab?.close(); toast({ variant: 'destructive', description: 'Could not open the file.' }); return; }
    const href = URL.createObjectURL(await res.blob());
    if (tab) tab.location.href = page ? `${href}#page=${page}` : href;
    else Object.assign(document.createElement('a'), { href, download: file.filename }).click();
  };

  const load = () => apiFetch(url).then((r) => (r.ok ? r.json() : null)).then((c) => {
    if (!c) return;
    setClaim(c);
    // Keep the textarea in sync with the saved draft unless the user is mid-edit.
    if (!appealDirtyRef.current) {
      const an = c.analysis as Analysis | null;
      setAppealText(an?.appealDraft ?? '');
      setAppealAi(an?.appealDraftAi ?? null);
      setAppealEdited(!!an?.appealDraftEdited);
    }
  }).catch(() => {});
  useEffect(() => {
    void load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [claimId]);

  const send = async (path: string, method: string, body?: object | FormData) => {
    setBusy(true);
    try {
      const json = body && !(body instanceof FormData);
      const res = await apiFetch(url + path, { method, headers: json ? { 'Content-Type': 'application/json' } : undefined, body: json ? JSON.stringify(body) : (body as FormData) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Request failed');
      await load();
      return true;
    } catch (err) {
      toast({ variant: 'destructive', description: err instanceof Error ? err.message : 'Request failed' });
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!claim) return (
    <AppLayout title="Claim" onPrefsOpen={() => setPrefsOpen(true)} currentDate={currentDate} prefsOpen={prefsOpen} onPrefsClose={() => setPrefsOpen(false)}>
      <p className="p-5 text-sm">Loading claim…</p>
    </AppLayout>
  );
  const a: Analysis | null = claim.analysis;
  return (
    <AppLayout title="Claim" onPrefsOpen={() => setPrefsOpen(true)} currentDate={currentDate} prefsOpen={prefsOpen} onPrefsClose={() => setPrefsOpen(false)}>
    <div className="mx-auto max-w-3xl p-5">
      <Link href="/claims" className="text-xs underline">← My claims</Link>
      <h1 className="mt-2 text-xl font-bold">{claim.contact.name} · {claim.claimNumber || 'Claim'}</h1>
      <button className="mt-1 text-xs underline" onClick={() => send('/archive', 'POST', { archived: !claim.archivedAt })}>{claim.archivedAt ? 'Restore claim' : 'Archive claim'}</button>
      {claim.archivedAt && <button className="ml-3 text-xs underline" onClick={async () => window.confirm('Permanently delete this claim, its documents and timeline?') && (await apiFetch(url, { method: 'DELETE' })).ok && window.history.back()}>Delete permanently</button>}
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-muted-foreground">Claim type
          <select value={form.claimType ?? claim.claimType ?? ''} onChange={(e) => setForm({ ...form, claimType: e.target.value })} className={input}>
            <option value="">Not set</option><option value="cashless">Cashless</option><option value="reimbursement">Reimbursement</option>
          </select>
        </label>
        <label className="text-xs text-muted-foreground">Status
          <select value={form.status ?? claim.status} onChange={(e) => setForm({ ...form, status: e.target.value })} className={input}>
            {STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
          </select>
        </label>
        {FIELDS.map(([k, label]) => (
          <label key={k} className="text-xs text-muted-foreground">{label}
            <input value={form[k] ?? claim[k] ?? ''} onChange={(e) => setForm({ ...form, [k]: e.target.value })} className={input} />
          </label>
        ))}
      </div>
      <button className={`mt-2 ${button}`} disabled={busy} onClick={async () => (await send('', 'PATCH', form)) && setForm({})}>Save claim</button>

      <h2 className="mt-6 font-semibold">Documents</h2>
      <p className="text-xs text-muted-foreground">Sent to Google Gemini for analysis. Verify results against the originals; this is not legal or medical advice.</p>
      {claim.files.map((f: any) => (
        <p key={f.id} className="mt-1 text-sm">
          <button className="underline" onClick={() => openDocument(f)}>{f.filename}</button>
          <span className="text-xs text-muted-foreground"> {a?.documents?.find((x) => x.file === f.filename)?.type.replace(/_/g, ' ')}</span> <button className="text-xs underline" onClick={() => window.confirm(`Delete ${f.filename}?`) && send(`/documents/${f.id}`, 'DELETE')}>Delete</button></p>
      ))}
      <input type="file" aria-label="Add document" accept=".pdf,.docx,.jpg,.jpeg,.png,.txt,.csv" className="mt-2 text-sm" onChange={(e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const body = new FormData();
        body.append('file', file);
        void send('/documents', 'POST', body);
        e.target.value = '';
      }} />
      <button className={`mt-2 flex items-center gap-2 ${button}`} disabled={busy || !claim.files.length} onClick={() => send('/analyze', 'POST')}>
        {busy && <LoaderCircle className="h-4 w-4 animate-spin" />}Analyze documents
      </button>
      {a && (
        <>
          <p className="mt-4 text-sm">{a.summary}</p>
          <Section title="Rejection reason" items={a.rejectionReason ? [a.rejectionReason] : []} />
          <Section title="Claimed vs offered" items={a.claimedAmount || a.offeredAmount ? [`Claimed: ${a.claimedAmount ?? 'not stated'}`, `Offered: ${a.offeredAmount ?? 'not stated'}`, ...a.differences] : a.differences} />
          {a.clauses.map((c, i) => {
            const f = claim.files.find((x: any) => x.filename === c.file);
            return (
              <div key={i} className="mt-3 text-sm">
                <p>“{c.quote}”</p>
                <p className="text-xs text-muted-foreground">AI explanation: {c.meaning}</p>
                <button className="text-xs underline" disabled={!f} onClick={() => openDocument(f, c.page)}>{c.file}{c.page ? `, page ${c.page} (AI-reported)` : ''}</button>
                <span className="text-xs"> · {c.verified ? 'quote found in file' : c.verified === false ? 'quote NOT found in file' : 'check against the original'}</span>
              </div>
            );
          })}
          <Section title="Missing documents" items={a.missingDocuments} />
          <Section title="Deadlines" items={a.deadlines} />
          <Section title="Ask the insurer" items={a.questionsForInsurer} />
          <Section title="Next steps" items={a.nextSteps} />
          {(a.appealDraft || appealText || a.appealDraftAi) && (
            <div className="mt-4">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-semibold">Appeal draft (review before sending)</h4>
                <span className="text-xs text-muted-foreground">
                  {appealEdited ? 'Edited by you — saved' : appealAi ? 'AI-generated' : ''}
                </span>
              </div>
              <textarea
                value={appealText}
                onChange={(e) => { setAppealText(e.target.value); setAppealDirty(true); }}
                rows={10}
                className="mt-1 w-full rounded-xl border border-card-border bg-background p-3 text-sm"
              />
              <div className="mt-2 flex gap-2">
                <button
                  className={button}
                  disabled={busy || !appealDirty}
                  onClick={async () => {
                    if (await send('/appeal', 'PUT', { text: appealText })) {
                      setAppealDirty(false);
                      setAppealEdited(appealAi !== null && appealText !== appealAi);
                    }
                  }}
                >Save appeal draft</button>
                {appealEdited && appealAi && (
                  <button
                    className={button}
                    disabled={busy}
                    onClick={async () => {
                      if (await send('/appeal', 'PUT', { revert: true })) {
                        setAppealText(appealAi);
                        setAppealEdited(false);
                        setAppealDirty(false);
                      }
                    }}
                  >Restore AI draft</button>
                )}
              </div>
            </div>
          )}
          <Section title="Not read" items={(a.skipped ?? [])} />
        </>
      )}

      <h2 className="mt-6 font-semibold">Call insurer</h2>
      <p className="text-xs text-muted-foreground">ClaimMate says it is an AI and asks the other person to press 1 before anything is transcribed.</p>
      <div className="mt-2 grid gap-2 sm:grid-cols-3">
        <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+14155550123" aria-label="Insurer phone number" className={input} />
        <select aria-label="Call language" value={language} onChange={(e) => setLanguage(e.target.value)} className={input}>
          <option value="auto">Auto</option><option value="en-IN">English (India)</option><option value="hi-IN">Hindi</option><option value="or-IN">Odia</option>
        </select>
        <input value={ivr} onChange={(e) => setIvr(e.target.value)} placeholder="Menu keys, e.g. wwww1ww2" aria-label="Phone menu keys (optional)" className={input} />
      </div>
      <button className={`mt-2 ${button}`} disabled={busy || !phone} onClick={() => window.confirm(`Let ClaimMate call ${phone} about claim ${claim.claimNumber || ''}?`) && send('/calls', 'POST', { phone, language, ivr })}>Call</button>
      {claim.calls.map((c: any) => (
        <details key={c.id} className="mt-2 text-sm">
          <summary>{new Date(c.createdAt).toLocaleString()} · {c.status} · {c.providerSid ? 'phone call' : 'browser simulation'}</summary>
          {c.messages.map((m: any) => <p key={m.id} className="mt-1"><b>{m.role === 'assistant' ? 'ClaimMate' : 'Them'}:</b> {m.content}</p>)}
        </details>
      ))}

      <h2 className="mt-6 font-semibold">Timeline</h2>
      {claim.events.map((e: any) => (
        <div key={e.id} className="mt-2 border-l-2 border-card-border pl-3 text-sm">
          <p className="text-xs text-muted-foreground">{new Date(e.createdAt).toLocaleString()}{e.data?.source && ` · ${e.data.source}`}</p>
          <p>{e.summary}</p>
          {e.data?.changes?.map((c: any) => <p key={c.field} className="text-xs">{c.field}: {c.from || '(blank)'} → {c.to || '(blank)'}</p>)}
          {e.type === 'update' && (e.data.confirmed ? <p className="text-xs">Confirmed by you</p> : (
            <div className="mt-1 rounded-xl border border-card-border p-3">
              <p className="text-xs">AI-extracted. Check against the transcript and correct before applying. Blank fields are left unchanged.</p>
              {UPDATE_FIELDS.map((k) => {
                const value = edits[e.id + k] ?? [].concat(e.data[k] ?? []).join(', ');
                const change = (v: string) => setEdits({ ...edits, [e.id + k]: v });
                return (
                  <label key={k} className="mt-1 block text-xs">{k}
                    {k === 'status' ? (
                      <select value={value} onChange={(ev) => change(ev.target.value)} className={input}>
                        <option value="">No change</option>
                        {STATUSES.map((x) => <option key={x} value={x}>{x.replace(/_/g, ' ')}</option>)}
                      </select>
                    ) : <input value={value} onChange={(ev) => change(ev.target.value)} className={input} />}
                  </label>
                );
              })}
              <button className={`mt-2 ${button}`} disabled={busy} onClick={() => send(`/events/${e.id}/confirm`, 'POST', Object.fromEntries(
                UPDATE_FIELDS.map((k) => [k, edits[e.id + k] ?? [].concat(e.data[k] ?? []).join(', ')]).filter(([, v]) => v)))}>Confirm and apply</button>
            </div>
          ))}
        </div>
      ))}
    </div>
    </AppLayout>
  );
}
