import { useCallback, useEffect, useState } from 'react';
import { LoaderCircle, Sparkles } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';
import { ExpenseTable } from './ExpenseTable';
import { SettlementComparison } from './SettlementComparison';
import { DeductionAnalysis } from './DeductionAnalysis';
import { BenchmarkPanel } from './BenchmarkPanel';
import { ValuationHistory } from './ValuationHistory';

const fmt = (n: any, currency = 'INR') => (n == null ? '—' : `${currency} ${Number(n).toLocaleString()}`);

export function ValuationTab({ claim, reload }: { claim: any; reload: () => void }) {
  const { toast } = useToast();
  const [runs, setRuns] = useState<any[]>([]);
  const [expenses, setExpenses] = useState<any[]>([]);
  const [benchmarks, setBenchmarks] = useState<any[]>([]);
  const [selectedRun, setSelectedRun] = useState<any>(null);
  const [explanation, setExplanation] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [r, e] = await Promise.all([
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/valuation/runs`),
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/valuation/expenses`),
      ]);
      if (r.ok) {
        const data = await r.json();
        setRuns(data);
        if (!selectedRun && data.length) setSelectedRun(data[0]);
      }
      if (e.ok) setExpenses(await e.json());
    } finally {
      setLoading(false);
    }
  }, [claim.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { load(); }, [load]);

  const latestResult = selectedRun?.result ?? null;

  const loadBenchmarks = async () => {
    const code = expenses.find((e) => e.procedureCode)?.procedureCode;
    if (!code) { toast({ variant: 'destructive', description: 'No procedure codes found in extracted expenses.' }); return; }
    const res = await apiFetch(`${API_BASE_URL}/claims/${claim.id}/valuation/benchmarks?procedureCode=${encodeURIComponent(code)}`);
    if (res.ok) setBenchmarks(await res.json());
    else toast({ variant: 'destructive', description: 'No benchmarks found for this procedure.' });
  };

  const act = async (key: string, path: string, body?: any) => {
    setBusy(key);
    try {
      const res = await apiFetch(`${API_BASE_URL}/claims/${claim.id}/valuation/${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed');
      if (path === 'explain') setExplanation(data.explanation);
      else { toast({ description: 'Done.' }); await load(); reload(); }
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Failed' });
    } finally { setBusy(null); }
  };

  if (loading) return <div className="flex justify-center py-10"><LoaderCircle className="h-5 w-5 animate-spin" /></div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Settlement valuation</h3>
        <div className="flex gap-2">
          <button disabled={!!busy} onClick={() => act('extract', 'extract-expenses')} className="rounded-full border border-card-border px-3 py-1.5 text-xs disabled:opacity-50">
            {busy === 'extract' ? 'Extracting…' : 'Extract expenses'}
          </button>
          <button disabled={!!busy} onClick={() => act('run', 'run')} className="rounded-full bg-primary px-3 py-1.5 text-xs text-primary-foreground disabled:opacity-50">
            {busy === 'run' ? 'Running…' : 'Run valuation'}
          </button>
        </div>
      </div>

      {latestResult && (
        <div className="rounded-xl border border-card-border p-4">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-semibold">Latest valuation</h4>
            <div className="flex gap-2">
              <select
                className="rounded-lg border border-card-border bg-background px-2 py-1 text-xs"
                value={selectedRun?.id ?? ''}
                onChange={(e) => setSelectedRun(runs.find((r) => r.id === e.target.value) ?? null)}
              >
                {runs.map((r) => <option key={r.id} value={r.id}>v{r.id.slice(-6)} · {r.status} · {new Date(r.createdAt).toLocaleDateString()}</option>)}
              </select>
              <button disabled={!!busy} onClick={() => act('explain', 'explain', { runId: selectedRun?.id })} className="flex items-center gap-1 rounded-full border border-card-border px-3 py-1 text-xs disabled:opacity-50">
                <Sparkles className="h-3 w-3" /> {busy === 'explain' ? 'Explaining…' : 'Explain'}
              </button>
            </div>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div><p className="text-[10px] uppercase text-muted-foreground">Claimed</p><p className="text-sm font-bold">{fmt(latestResult.totals?.claimedTotal ?? latestResult.claimedTotal, latestResult.currency)}</p></div>
            <div><p className="text-[10px] uppercase text-muted-foreground">Verified</p><p className="text-sm font-bold text-green-600">{fmt(latestResult.totals?.verifiedTotal ?? latestResult.verifiedTotal, latestResult.currency)}</p></div>
            <div><p className="text-[10px] uppercase text-muted-foreground">Deducted</p><p className="text-sm font-bold text-red-600">{fmt(latestResult.totals?.deductedTotal ?? latestResult.deductedTotal, latestResult.currency)}</p></div>
            <div><p className="text-[10px] uppercase text-muted-foreground">Confidence</p><p className="text-sm font-bold">{latestResult.matchConfidence ?? '—'}</p></div>
          </div>
          {explanation && <p className="mt-3 rounded-lg bg-muted p-3 text-xs">{explanation}</p>}
        </div>
      )}

      <SettlementComparison comparison={latestResult?.comparison} />
      <DeductionAnalysis run={latestResult} />

      <div>
        <div className="mb-2 flex items-center justify-between">
          <h4 className="text-sm font-semibold">Expense items</h4>
          <button onClick={loadBenchmarks} className="text-xs underline text-muted-foreground">Load benchmarks</button>
        </div>
        <ExpenseTable expenses={expenses} />
      </div>

      {benchmarks.length > 0 && <BenchmarkPanel benchmarks={benchmarks} />}
      <ValuationHistory runs={runs} />
    </div>
  );
}
