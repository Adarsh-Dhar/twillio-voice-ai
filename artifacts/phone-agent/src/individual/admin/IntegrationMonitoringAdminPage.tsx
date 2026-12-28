import { useCallback, useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';

export function IntegrationMonitoringAdminPage() {
  const [summary, setSummary] = useState<any>(null);
  const [events, setEvents] = useState<any[]>([]);
  const [outbox, setOutbox] = useState<any[]>([]);
  const [tab, setTab] = useState<'events' | 'outbox'>('events');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [s, e, o] = await Promise.all([
        apiFetch(`${API_BASE_URL}/admin/integration-monitoring/summary`),
        apiFetch(`${API_BASE_URL}/admin/integration-monitoring/events`),
        apiFetch(`${API_BASE_URL}/admin/integration-monitoring/workflow-events`),
      ]);
      if (s.ok) setSummary(await s.json());
      if (e.ok) setEvents(await e.json());
      if (o.ok) setOutbox(await o.json());
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  if (loading) return <div className="flex justify-center py-10"><LoaderCircle className="h-5 w-5 animate-spin" /></div>;

  const intStats = summary?.integrationEvents ?? {};
  const wfStats = summary?.workflowEvents ?? {};

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">Integration monitoring</h1>

      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label="Integrations" value={summary?.integrations?.length ?? 0} />
        <Stat label="SLA breaches" value={summary?.slaBreaches ?? 0} warn={(summary?.slaBreaches ?? 0) > 0} />
        <Stat label="Dead workflow events" value={summary?.deadWorkflowEvents ?? 0} warn={(summary?.deadWorkflowEvents ?? 0) > 0} />
        <Stat label="Failed integration events" value={intStats.failed ?? 0} warn={(intStats.failed ?? 0) > 0} />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-card-border p-3">
          <p className="text-xs font-semibold uppercase text-muted-foreground">Integration event status</p>
          <div className="mt-2 flex flex-wrap gap-1">
            {Object.entries(intStats).map(([k, v]) => <span key={k} className="rounded-full bg-muted px-2 py-0.5 text-[11px]">{k}: {String(v)}</span>)}
            {!Object.keys(intStats).length && <span className="text-xs text-muted-foreground">No events</span>}
          </div>
        </div>
        <div className="rounded-xl border border-card-border p-3">
          <p className="text-xs font-semibold uppercase text-muted-foreground">Workflow outbox status</p>
          <div className="mt-2 flex flex-wrap gap-1">
            {Object.entries(wfStats).map(([k, v]) => <span key={k} className="rounded-full bg-muted px-2 py-0.5 text-[11px]">{k}: {String(v)}</span>)}
            {!Object.keys(wfStats).length && <span className="text-xs text-muted-foreground">No events</span>}
          </div>
        </div>
      </div>

      <div className="flex gap-1 border-b border-card-border">
        {(['events', 'outbox'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`px-3 py-1.5 text-sm capitalize ${tab === t ? 'border-b-2 border-foreground font-semibold' : 'text-muted-foreground'}`}>{t === 'events' ? 'Integration events' : 'Workflow outbox'}</button>
        ))}
      </div>

      {tab === 'events' ? (
        <ul className="space-y-1">
          {events.map((e: any) => (
            <li key={e.id} className="rounded-lg border border-card-border px-3 py-2 text-xs">
              <span className={`mr-1 font-semibold ${e.processingStatus === 'failed' || e.processingStatus === 'rejected' ? 'text-red-600' : e.processingStatus === 'processed' ? 'text-green-600' : 'text-amber-600'}`}>{e.processingStatus}</span>
              {e.eventType} · {e.integration?.adapterKey} · claim {e.claim?.claimNumber ?? e.claimId}
              <span className="ml-2 text-muted-foreground">{new Date(e.receivedAt).toLocaleString()}</span>
            </li>
          ))}
          {!events.length && <li className="text-xs text-muted-foreground">No integration events.</li>}
        </ul>
      ) : (
        <ul className="space-y-1">
          {outbox.map((e: any) => (
            <li key={e.id} className="rounded-lg border border-card-border px-3 py-2 text-xs">
              <span className={`mr-1 font-semibold ${e.status === 'dead' ? 'text-red-600' : e.status === 'processed' ? 'text-green-600' : 'text-amber-600'}`}>{e.status}</span>
              {e.eventType} · claim {e.claim?.claimNumber ?? e.claimId} · attempts {e.attempts}
              {e.lastError && <span className="block text-muted-foreground">{e.lastError}</span>}
              <span className="ml-2 text-muted-foreground">{new Date(e.createdAt).toLocaleString()}</span>
            </li>
          ))}
          {!outbox.length && <li className="text-xs text-muted-foreground">No workflow events.</li>}
        </ul>
      )}
    </div>
  );
}

function Stat({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <div className={`rounded-xl border p-3 ${warn ? 'border-red-300 bg-red-50' : 'border-card-border'}`}>
      <p className="text-2xl font-bold">{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}
