import { useEffect, useState } from 'react';
import { Link, useParams } from 'wouter';
import { LoaderCircle } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { AppLayout } from '@/individual/components/layout';
import { useSharedState } from '@/hooks/useSharedState';
import { useToast } from '@/hooks/use-toast';

const button = 'rounded-full border border-card-border px-3 py-1.5 text-xs disabled:opacity-50';

export function PolicyDetailPage() {
  const { prefsOpen, setPrefsOpen, currentDate } = useSharedState();
  const { policyId } = useParams<{ policyId: string }>();
  const { toast } = useToast();
  const [policy, setPolicy] = useState<any>(null);
  const [clauses, setClauses] = useState<any[]>([]);
  const [coverage, setCoverage] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  const base = `${API_BASE_URL}/policies/${policyId}`;
  const load = () => {
    apiFetch(base).then((r) => (r.ok ? r.json() : null)).then(setPolicy).catch(() => {});
    apiFetch(`${base}/clauses`).then((r) => (r.ok ? r.json() : [])).then(setClauses).catch(() => {});
    apiFetch(`${base}/coverage`).then((r) => (r.ok ? r.json() : null)).then(setCoverage).catch(() => {});
  };
  useEffect(() => { void load(); }, [policyId]);

  const upload = async (file: File) => {
    setBusy(true);
    try {
      const body = new FormData();
      body.append('file', file);
      const res = await apiFetch(`${base}/documents`, { method: 'POST', body });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Upload failed');
      const data = await res.json();
      toast({ description: `Indexed ${data.extraction?.pages ?? 0} pages.` });
      load();
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Upload failed' });
    } finally {
      setBusy(false);
    }
  };

  if (!policy) return (
    <AppLayout title="Policy" onPrefsOpen={() => setPrefsOpen(true)} currentDate={currentDate} prefsOpen={prefsOpen} onPrefsClose={() => setPrefsOpen(false)}>
      <p className="p-5 text-sm">Loading policy…</p>
    </AppLayout>
  );

  return (
    <AppLayout title="Policy" onPrefsOpen={() => setPrefsOpen(true)} currentDate={currentDate} prefsOpen={prefsOpen} onPrefsClose={() => setPrefsOpen(false)}>
      <div className="mx-auto max-w-3xl p-5">
        <Link href="/policies" className="text-xs underline">← Policies</Link>
        <h1 className="mt-2 text-xl font-bold">{policy.insurerContact?.name ?? 'Insurer'} · {policy.policyNumber ?? 'Policy'}</h1>
        <p className="text-xs text-muted-foreground">
          {policy.policyType?.replace(/_/g, ' ')} · {policy.status}
          {policy.sumInsured != null && ` · sum insured ${policy.currency ?? ''} ${policy.sumInsured}`}
        </p>

        {coverage && (
          <div className="mt-4 rounded-[22px] border border-card-border bg-card p-4 text-sm">
            <h3 className="font-semibold">Coverage summary</h3>
            <pre className="mt-2 overflow-x-auto text-xs">{JSON.stringify(coverage, null, 2)}</pre>
          </div>
        )}

        <h2 className="mt-6 font-semibold">Documents</h2>
        {(policy.documents ?? []).map((d: any) => (
          <p key={d.id} className="mt-1 text-sm">{d.filename} <span className="text-xs text-muted-foreground">{d.documentType?.replace(/_/g, ' ')} · {d.pageCount ?? '?'}p · {d.processingStatus}</span></p>
        ))}
        <input type="file" aria-label="Upload policy document" accept=".pdf,.docx,.jpg,.jpeg,.png,.txt,.csv" className="mt-2 text-sm" disabled={busy} onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void upload(f);
          e.target.value = '';
        }} />

        <h2 className="mt-6 font-semibold">Clauses ({clauses.length})</h2>
        <ul className="mt-2 space-y-1">
          {clauses.map((c: any) => (
            <li key={c.id} className="rounded-lg border border-card-border px-3 py-2 text-xs">
              <b>{[c.clauseNumber, c.title].filter(Boolean).join(' ') || 'clause'}{c.pageNumber != null && ` · p.${c.pageNumber}`}</b>
              <p className="mt-0.5 text-muted-foreground">{String(c.clauseText ?? '').slice(0, 300)}</p>
            </li>
          ))}
          {clauses.length === 0 && <li className="text-sm text-muted-foreground">No clauses indexed yet. Upload a policy document.</li>}
        </ul>

        {(policy.claims ?? []).length > 0 && (
          <>
            <h2 className="mt-6 font-semibold">Claims on this policy</h2>
            {policy.claims.map((c: any) => (
              <Link key={c.id} href={`/claims/${c.id}`} className="mt-1 block text-sm underline">{c.claimNumber ?? c.id} · {c.status}{c.claimAmount != null && ` · ${c.claimAmount}`}</Link>
            ))}
          </>
        )}
      </div>
    </AppLayout>
  );
}
