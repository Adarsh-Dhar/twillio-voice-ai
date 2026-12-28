import { useCallback, useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';
import { WorkflowStageTimeline } from './WorkflowStageTimeline';
import { WorkflowStepCard } from './WorkflowStepCard';
import { SLACountdown } from './SLACountdown';
import { EscalationPanel } from './EscalationPanel';
import { WorkflowHistory } from './WorkflowHistory';

export function WorkflowTab({ claim, reload }: { claim: any; reload: () => void }) {
  const { toast } = useToast();
  const [status, setStatus] = useState<any>(null);
  const [history, setHistory] = useState<any>(null);
  const [escalations, setEscalations] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [s, h, e] = await Promise.all([
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/workflow`),
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/workflow/history`),
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/workflow/escalations`),
      ]);
      if (s.ok) setStatus(await s.json());
      if (h.ok) setHistory(await h.json());
      if (e.ok) setEscalations((await e.json()).escalations ?? []);
    } finally {
      setLoading(false);
    }
  }, [claim.id]);

  useEffect(() => { load(); }, [load]);

  const transition = async (to: string) => {
    const reason = window.prompt(`Reason for moving to "${to.replace(/_/g, ' ')}"? (optional)`);
    if (reason === null) return;
    const res = await apiFetch(`${API_BASE_URL}/claims/${claim.id}/workflow/transition`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: to, reason }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { toast({ variant: 'destructive', description: data.error || 'Transition failed' }); return; }
    toast({ description: `Status → ${to.replace(/_/g, ' ')}` });
    load(); reload();
  };

  if (loading) return <div className="flex justify-center py-10"><LoaderCircle className="h-5 w-5 animate-spin" /></div>;

  const instance = status?.instance;
  const instSteps = status?.steps ?? [];
  const clocks = status?.activeSLAs ?? history?.slas?.filter((c: any) => ['running', 'paused'].includes(c.status)) ?? [];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Case workflow</h3>
        {!instance && (
          <button
            className="rounded-full border border-card-border px-3 py-1.5 text-xs"
            onClick={async () => {
              const res = await apiFetch(`${API_BASE_URL}/claims/${claim.id}/workflow/ensure`, { method: 'POST' });
              if (res.ok) { load(); reload(); } else toast({ variant: 'destructive', description: 'Could not start workflow' });
            }}
          >Start workflow</button>
        )}
      </div>

      {!instance ? (
        <p className="rounded-xl border border-card-border p-4 text-sm text-muted-foreground">
          No active workflow. One starts automatically when claim events arrive, or start it manually.
        </p>
      ) : (
        <>
          <div className="rounded-xl border border-card-border p-3">
            <p className="text-sm font-medium">{status?.definition?.name ?? 'Workflow'} — {instance.status}</p>
            <p className="text-xs text-muted-foreground">Current stage: {instance.currentStage ?? '—'}</p>
          </div>

          <WorkflowStageTimeline steps={instance.definition?.steps ?? []} currentStage={instance.currentStage} instanceSteps={instSteps} />

          {instSteps.length > 0 && (
            <div>
              <h4 className="mb-2 text-sm font-semibold">Steps</h4>
              <div className="grid gap-2 sm:grid-cols-2">
                {instSteps.map((s: any) => <WorkflowStepCard key={s.stepCode} step={s} />)}
              </div>
            </div>
          )}

          {clocks.length > 0 && (
            <div>
              <h4 className="mb-2 text-sm font-semibold">SLA clocks</h4>
              <div className="space-y-2">{clocks.map((c: any) => <SLACountdown key={c.id} clock={c} onChanged={load} />)}</div>
            </div>
          )}

          <EscalationPanel claimId={claim.id} escalations={escalations} onDone={load} />

          <div>
            <h4 className="mb-2 text-sm font-semibold">Manual transition</h4>
            <div className="flex flex-wrap gap-2">
              {['submitted', 'under_review', 'approved', 'partially_approved', 'rejected', 'closed'].map((s) => (
                <button key={s} onClick={() => transition(s)} className="rounded-full border border-card-border px-3 py-1 text-xs hover:bg-muted">
                  → {s.replace(/_/g, ' ')}
                </button>
              ))}
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">Transitions are validated by the claim state machine.</p>
          </div>
        </>
      )}

      <details className="rounded-xl border border-card-border p-3">
        <summary className="cursor-pointer text-sm font-semibold">Workflow history</summary>
        <div className="mt-3"><WorkflowHistory history={history} /></div>
      </details>
    </div>
  );
}
