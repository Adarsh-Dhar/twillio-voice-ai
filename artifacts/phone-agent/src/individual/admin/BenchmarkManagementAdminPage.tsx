import { useCallback, useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';

interface BenchmarkImport {
  source: string;
  sourceUrl: string;
  license: string;
  methodology: string;
  jurisdiction: string;
  region: string;
  procedureCode: string;
  providerCategory: string;
  effectiveDate: string;
  expiryDate: string;
  observations: Array<{
    procedureCode: string;
    region: string;
    observedLow: string;
    observedMedian: string;
    observedHigh: string;
    currency: string;
    sampleSize: number | '';
    observedAt: string;
  }>;
}

const EMPTY_OBSERVATION = {
  procedureCode: '', region: '', observedLow: '', observedMedian: '', observedHigh: '',
  currency: 'INR', sampleSize: '' as number | '', observedAt: '',
};

const EMPTY_FORM: BenchmarkImport = {
  source: '', sourceUrl: '', license: '', methodology: '',
  jurisdiction: '', region: '', procedureCode: '', providerCategory: '',
  effectiveDate: '', expiryDate: '',
  observations: [{ ...EMPTY_OBSERVATION }],
};

const RELIABILITY = ['official', 'licensed', 'aggregator', 'unverified'] as const;

const input = 'w-full rounded-xl border border-card-border bg-background px-3 py-2 text-sm text-foreground';
const button = 'rounded-full border border-card-border px-4 py-2 text-sm disabled:opacity-50';

export function BenchmarkManagementAdminPage() {
  const { toast } = useToast();
  const [datasets, setDatasets] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<BenchmarkImport>(EMPTY_FORM);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await apiFetch(`${API_BASE_URL}/admin/benchmarks`);
      if (r.ok) setDatasets(await r.json());
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const act = async (id: string, action: 'approve' | 'reject' | 'retire', body?: object) => {
    setBusy(true);
    try {
      const r = await apiFetch(`${API_BASE_URL}/admin/benchmarks/${id}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
      if (r.ok) { toast({ title: `Dataset ${action}d` }); await load(); }
      else toast({ title: `Failed to ${action}`, description: (await r.json().catch(() => ({}))).error, variant: 'destructive' });
    } finally { setBusy(false); }
  };

  const approve = async (d: any) => {
    const reliability = window.prompt(
      `Reliability for "${d.source}"?\n${RELIABILITY.join(' | ')}\n(official requires sourceUrl, license and methodology)`,
      d.sourceReliability === 'unverified' ? 'licensed' : d.sourceReliability,
    );
    if (reliability === null) return;
    if (!(RELIABILITY as readonly string[]).includes(reliability)) {
      toast({ title: 'Invalid reliability', variant: 'destructive' });
      return;
    }
    await act(d.id, 'approve', { sourceReliability: reliability });
  };

  const reject = async (d: any) => {
    const reason = window.prompt('Rejection reason (optional):');
    if (reason === null) return;
    await act(d.id, 'reject', { reason });
  };

  const submit = async () => {
    setBusy(true);
    try {
      const observations = form.observations
        .filter((o) => o.procedureCode.trim())
        .map((o) => ({
          procedureCode: o.procedureCode.trim(),
          region: o.region || null,
          observedLow: o.observedLow,
          observedMedian: o.observedMedian,
          observedHigh: o.observedHigh,
          currency: o.currency || 'INR',
          sampleSize: o.sampleSize === '' ? null : Number(o.sampleSize),
          observedAt: o.observedAt || null,
        }));
      const r = await apiFetch(`${API_BASE_URL}/admin/benchmarks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: form.source, sourceUrl: form.sourceUrl || null, license: form.license || null,
          methodology: form.methodology || null, jurisdiction: form.jurisdiction || null,
          region: form.region || null, procedureCode: form.procedureCode || null,
          providerCategory: form.providerCategory || null,
          effectiveDate: form.effectiveDate || null, expiryDate: form.expiryDate || null,
          observations,
        }),
      });
      if (r.ok) {
        toast({ title: 'Dataset imported as pending review' });
        setForm(EMPTY_FORM);
        setShowForm(false);
        await load();
      } else {
        toast({ title: 'Import failed', description: (await r.json().catch(() => ({}))).error, variant: 'destructive' });
      }
    } finally { setBusy(false); }
  };

  const setObs = (i: number, patch: Partial<BenchmarkImport['observations'][number]>) =>
    setForm({ ...form, observations: form.observations.map((o, j) => (j === i ? { ...o, ...patch } : o)) });

  if (loading) return <div className="flex justify-center py-10"><LoaderCircle className="h-5 w-5 animate-spin" /></div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Benchmark datasets</h1>
        <button className={button} onClick={() => setShowForm(!showForm)}>{showForm ? 'Cancel' : 'Import dataset'}</button>
      </div>

      {showForm && (
        <div className="rounded-xl border border-card-border p-4">
          <h2 className="mb-3 text-sm font-semibold">Import dataset (lands as pending review / unverified)</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs text-muted-foreground">Source (publisher) *
              <input value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} className={input} />
            </label>
            <label className="text-xs text-muted-foreground">Source URL
              <input value={form.sourceUrl} onChange={(e) => setForm({ ...form, sourceUrl: e.target.value })} className={input} />
            </label>
            <label className="text-xs text-muted-foreground">License
              <input value={form.license} onChange={(e) => setForm({ ...form, license: e.target.value })} className={input} />
            </label>
            <label className="text-xs text-muted-foreground">Methodology
              <input value={form.methodology} onChange={(e) => setForm({ ...form, methodology: e.target.value })} className={input} />
            </label>
            <label className="text-xs text-muted-foreground">Jurisdiction
              <input value={form.jurisdiction} onChange={(e) => setForm({ ...form, jurisdiction: e.target.value })} className={input} />
            </label>
            <label className="text-xs text-muted-foreground">Region
              <input value={form.region} onChange={(e) => setForm({ ...form, region: e.target.value })} className={input} />
            </label>
            <label className="text-xs text-muted-foreground">Procedure code
              <input value={form.procedureCode} onChange={(e) => setForm({ ...form, procedureCode: e.target.value })} className={input} />
            </label>
            <label className="text-xs text-muted-foreground">Provider category
              <input value={form.providerCategory} onChange={(e) => setForm({ ...form, providerCategory: e.target.value })} className={input} />
            </label>
            <label className="text-xs text-muted-foreground">Effective date
              <input type="date" value={form.effectiveDate} onChange={(e) => setForm({ ...form, effectiveDate: e.target.value })} className={input} />
            </label>
            <label className="text-xs text-muted-foreground">Expiry date
              <input type="date" value={form.expiryDate} onChange={(e) => setForm({ ...form, expiryDate: e.target.value })} className={input} />
            </label>
          </div>

          <p className="mt-3 text-xs font-semibold uppercase text-muted-foreground">Observations</p>
          <div className="mt-1 space-y-2">
            {form.observations.map((o, i) => (
              <div key={i} className="grid gap-2 rounded-lg border border-card-border p-2 sm:grid-cols-7">
                <input placeholder="procedureCode" value={o.procedureCode} onChange={(e) => setObs(i, { procedureCode: e.target.value })} className={input} />
                <input placeholder="region" value={o.region} onChange={(e) => setObs(i, { region: e.target.value })} className={input} />
                <input placeholder="low" value={o.observedLow} onChange={(e) => setObs(i, { observedLow: e.target.value })} className={input} />
                <input placeholder="median" value={o.observedMedian} onChange={(e) => setObs(i, { observedMedian: e.target.value })} className={input} />
                <input placeholder="high" value={o.observedHigh} onChange={(e) => setObs(i, { observedHigh: e.target.value })} className={input} />
                <input placeholder="size" type="number" min={0} value={o.sampleSize} onChange={(e) => setObs(i, { sampleSize: e.target.value === '' ? '' : Number(e.target.value) })} className={input} />
                <input placeholder="observedAt" value={o.observedAt} onChange={(e) => setObs(i, { observedAt: e.target.value })} className={input} />
              </div>
            ))}
          </div>
          <button className={`mt-2 ${button}`} onClick={() => setForm({ ...form, observations: [...form.observations, { ...EMPTY_OBSERVATION }] })}>+ Add observation</button>
          <button className={`ml-2 mt-2 ${button}`} disabled={busy || !form.source || !form.observations.some((o) => o.procedureCode.trim())} onClick={submit}>
            {busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : 'Import as pending review'}
          </button>
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-card-border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-card-border text-left text-xs text-muted-foreground">
              <th className="px-3 py-2">Source</th>
              <th className="px-3 py-2">Source URL</th>
              <th className="px-3 py-2">Jurisdiction</th>
              <th className="px-3 py-2">Procedure</th>
              <th className="px-3 py-2">License</th>
              <th className="px-3 py-2">Methodology</th>
              <th className="px-3 py-2">Observations</th>
              <th className="px-3 py-2">Approval</th>
              <th className="px-3 py-2">Reliability</th>
              <th className="px-3 py-2"></th>
            </tr>
          </thead>
          <tbody>
            {datasets.map((d: any) => (
              <tr key={d.id} className="border-b border-card-border/50 align-top">
                <td className="px-3 py-2">{d.source}</td>
                <td className="max-w-[10rem] truncate px-3 py-2 text-xs">{d.sourceUrl ? <a className="underline" href={d.sourceUrl} target="_blank" rel="noreferrer">link</a> : '—'}</td>
                <td className="px-3 py-2 text-xs">{[d.jurisdiction, d.region].filter(Boolean).join(' / ') || '—'}</td>
                <td className="px-3 py-2 font-mono text-xs">{d.procedureCode ?? '—'}</td>
                <td className="max-w-[10rem] truncate px-3 py-2 text-xs">{d.license ?? '—'}</td>
                <td className="max-w-[12rem] truncate px-3 py-2 text-xs">{d.methodology ?? '—'}</td>
                <td className="px-3 py-2 text-xs">{d._count?.observations ?? 0}</td>
                <td className="px-3 py-2">
                  <span className={`rounded-full px-2 py-0.5 text-[11px] ${d.approvalStatus === 'approved' ? 'bg-green-100 text-green-800' : d.approvalStatus === 'rejected' ? 'bg-red-100 text-red-800' : d.approvalStatus === 'retired' ? 'bg-muted' : 'bg-amber-100 text-amber-800'}`}>{d.approvalStatus}</span>
                </td>
                <td className="px-3 py-2 text-xs">{d.sourceReliability}</td>
                <td className="px-3 py-2">
                  <div className="flex gap-2">
                    {d.approvalStatus !== 'approved' && d.approvalStatus !== 'retired' && (
                      <button className="text-xs underline" disabled={busy} onClick={() => approve(d)}>Approve</button>
                    )}
                    {d.approvalStatus !== 'rejected' && d.approvalStatus !== 'retired' && (
                      <button className="text-xs underline" disabled={busy} onClick={() => reject(d)}>Reject</button>
                    )}
                    {d.approvalStatus !== 'retired' && (
                      <button className="text-xs underline" disabled={busy} onClick={() => act(d.id, 'retire')}>Retire</button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {!datasets.length && (
              <tr><td colSpan={10} className="px-3 py-6 text-center text-xs text-muted-foreground">No benchmark datasets.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
