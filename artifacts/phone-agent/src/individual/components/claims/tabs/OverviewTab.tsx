import { useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';

export const STATUSES = ['open', 'submitted', 'under_review', 'documents_requested', 'approved', 'partially_approved', 'rejected', 'paid', 'closed'];
export const UPDATE_FIELDS = ['status', 'explanation', 'representative', 'reference', 'missingDocuments', 'nextAction', 'nextActionDate', 'settlementAmount'];

const FIELDS = [
  ['claimNumber', 'Claim number'], ['policyNumber', 'Policy number'], ['policyholder', 'Policyholder'],
  ['reference', 'Reference number'], ['representative', 'Representative'], ['explanation', 'Insurer explanation'],
  ['missingDocuments', 'Documents still needed'], ['claimAmount', 'Claim amount'], ['settlementAmount', 'Settlement amount'],
  ['nextAction', 'Next action'], ['nextActionDate', 'Next action date'],
];
const input = 'w-full rounded-xl border border-card-border bg-background px-3 py-2 text-sm text-foreground';
const button = 'rounded-full border border-card-border px-4 py-2 text-sm disabled:opacity-50';

function Section({ title, items }: { title: string; items: string[] }) {
  if (!items?.length) return null;
  return (
    <div className="mt-4">
      <h4 className="text-sm font-semibold">{title}</h4>
      <ul className="mt-1 list-disc pl-5 text-sm">{items.map((t, i) => <li key={i}>{t}</li>)}</ul>
    </div>
  );
}

export function OverviewTab({ claim, analysis, send, busy }: {
  claim: any;
  analysis: any;
  send: (path: string, method: string, body?: object | FormData) => Promise<boolean>;
  busy: boolean;
}) {
  const { toast } = useToast();
  const [form, setForm] = useState<Record<string, string>>({});
  const [phone, setPhone] = useState('');
  const [language, setLanguage] = useState('auto');
  const [ivr, setIvr] = useState('');
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [milestones, setMilestones] = useState<Record<string, { preAuthorization?: boolean; treatmentCompleted?: boolean }>>({});

  return (
    <div>
      <div className="grid gap-2 sm:grid-cols-2">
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

      {analysis && (
        <>
          <p className="mt-4 text-sm">{analysis.summary}</p>
          <Section title="Claimed vs offered" items={analysis.claimedAmount || analysis.offeredAmount ? [`Claimed: ${analysis.claimedAmount ?? 'not stated'}`, `Offered: ${analysis.offeredAmount ?? 'not stated'}`, ...(analysis.differences ?? [])] : analysis.differences} />
          <Section title="Ask the insurer" items={analysis.questionsForInsurer} />
          <Section title="Next steps" items={analysis.nextSteps} />
          <Section title="Not read" items={analysis.skipped} />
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
      {(claim.calls ?? []).map((c: any) => (
        <details key={c.id} className="mt-2 text-sm">
          <summary>{new Date(c.createdAt).toLocaleString()} · {c.status} · {c.providerSid ? 'phone call' : 'browser simulation'}</summary>
          {(c.messages ?? []).map((m: any) => <p key={m.id} className="mt-1"><b>{m.role === 'assistant' ? 'ClaimMate' : 'Them'}:</b> {m.content}</p>)}
        </details>
      ))}

      <h2 className="mt-6 font-semibold">Timeline</h2>
      {(claim.events ?? []).map((e: any) => (
        <div key={e.id} className="mt-2 border-l-2 border-card-border pl-3 text-sm">
          <p className="text-xs text-muted-foreground">{new Date(e.createdAt).toLocaleString()}{e.data?.source && ` · ${e.data.source}`}</p>
          <p>{e.summary}</p>
          {e.data?.changes?.map((c: any) => <p key={c.field} className="text-xs">{c.field}: {c.from || '(blank)'} → {c.to || '(blank)'}</p>)}
          {e.type === 'update' && (e.data.confirmed ? <p className="text-xs">Confirmed by you</p> : (
            <div className="mt-1 rounded-xl border border-card-border p-3">
              <p className="text-xs">AI-extracted. Check against the transcript and correct before applying. Blank fields are left unchanged.</p>
              {(e.data.cashlessMilestones?.preAuthorization || e.data.cashlessMilestones?.treatmentCompleted) && (
                <div className="mt-2 rounded-lg bg-muted/50 p-2">
                  <p className="text-xs font-semibold">Call milestones — confirm only what was actually stated:</p>
                  {e.data.cashlessMilestones?.preAuthorization && (
                    <label className="mt-1 flex items-start gap-2 text-xs">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={!!milestones[e.id]?.preAuthorization}
                        onChange={(ev) => setMilestones({ ...milestones, [e.id]: { ...milestones[e.id], preAuthorization: ev.target.checked } })}
                      />
                      <span>
                        Pre-authorization {e.data.cashlessMilestones.preAuthorization.status ?? 'mentioned'}
                        {e.data.cashlessMilestones.preAuthorization.reference ? ` · ref ${e.data.cashlessMilestones.preAuthorization.reference}` : ''}
                        {e.data.cashlessMilestones.preAuthorization.sourceQuote ? ` — “${e.data.cashlessMilestones.preAuthorization.sourceQuote}”` : ''}
                      </span>
                    </label>
                  )}
                  {e.data.cashlessMilestones?.treatmentCompleted && (
                    <label className="mt-1 flex items-start gap-2 text-xs">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={!!milestones[e.id]?.treatmentCompleted}
                        onChange={(ev) => setMilestones({ ...milestones, [e.id]: { ...milestones[e.id], treatmentCompleted: ev.target.checked } })}
                      />
                      <span>
                        Treatment completed
                        {e.data.cashlessMilestones.treatmentCompleted.sourceQuote ? ` — “${e.data.cashlessMilestones.treatmentCompleted.sourceQuote}”` : ''}
                      </span>
                    </label>
                  )}
                </div>
              )}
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
              <button className={`mt-2 ${button}`} disabled={busy} onClick={() => send(`/events/${e.id}/confirm`, 'POST', {
                ...Object.fromEntries(
                  UPDATE_FIELDS.map((k) => [k, edits[e.id + k] ?? [].concat(e.data[k] ?? []).join(', ')]).filter(([, v]) => v)),
                ...(milestones[e.id]?.preAuthorization ? { confirmPreAuthorization: true } : {}),
                ...(milestones[e.id]?.treatmentCompleted ? { confirmTreatmentCompleted: true } : {}),
              })}>Confirm and apply</button>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
