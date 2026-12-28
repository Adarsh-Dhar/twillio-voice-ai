import { useCallback, useEffect, useState } from 'react';
import { LoaderCircle, RefreshCw } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';
import { ReadinessScoreCard } from './ReadinessScoreCard';
import { ReadinessCheckList } from './ReadinessCheckList';
import { ReadinessBlockerCard } from './ReadinessBlockerCard';
import { ReadinessHistory } from './ReadinessHistory';

export function ReadinessTab({ claim, reload }: { claim: any; reload: () => void }) {
  const { toast } = useToast();
  const [assessment, setAssessment] = useState<any>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [a, h] = await Promise.all([
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/readiness`),
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/readiness/history`),
      ]);
      if (a.ok) setAssessment((await a.json()).assessment);
      if (h.ok) setHistory(await h.json());
    } finally {
      setLoading(false);
    }
  }, [claim.id]);

  useEffect(() => { load(); }, [load]);

  const run = async () => {
    setRunning(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/claims/${claim.id}/readiness/run`, { method: 'POST' });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Assessment failed');
      toast({ description: 'Readiness assessment complete.' });
      await load();
      reload();
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Assessment failed' });
    } finally {
      setRunning(false);
    }
  };

  if (loading) return <div className="flex justify-center py-10"><LoaderCircle className="h-5 w-5 animate-spin" /></div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Claim readiness</h3>
        <button
          onClick={run}
          disabled={running}
          className="flex items-center gap-1 rounded-full border border-card-border px-3 py-1.5 text-xs disabled:opacity-50"
        >
          {running ? <LoaderCircle className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />} Re-assess
        </button>
      </div>
      {assessment ? (
        <>
          <ReadinessScoreCard assessment={assessment} />
          <ReadinessBlockerCard assessment={assessment} />
          <ReadinessCheckList checks={assessment.checks ?? []} />
        </>
      ) : (
        <p className="rounded-xl border border-card-border p-4 text-sm text-muted-foreground">
          No readiness assessment yet. Run one to check policy eligibility, documents and submission requirements.
        </p>
      )}
      <ReadinessHistory history={history} />
    </div>
  );
}
