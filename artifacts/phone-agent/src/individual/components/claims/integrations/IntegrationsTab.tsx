import { useCallback, useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';
import { IntegrationCapabilityCard } from './IntegrationCapabilityCard';
import { ExternalClaimReference } from './ExternalClaimReference';
import { IntegrationHistory } from './IntegrationHistory';

export function IntegrationsTab({ claim, reload }: { claim: any; reload: () => void }) {
  const { toast } = useToast();
  const [caps, setCaps] = useState<any>(null);
  const [refs, setRefs] = useState<any[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const [eligibility, setEligibility] = useState<any>(null);
  const [checking, setChecking] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [c, r] = await Promise.all([
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/integrations`),
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/integrations/references`),
      ]);
      if (c.ok) setCaps(await c.json());
      if (r.ok) {
        const data = await r.json();
        setRefs(data.references ?? []);
        setEvents(data.events ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [claim.id]);

  useEffect(() => { load(); }, [load]);

  const checkEligibility = async () => {
    const integration = caps?.integrations?.find((i: any) => i.capabilities?.eligibility) ?? caps?.integrations?.[0];
    if (!integration) { setEligibility({ error: 'No insurer integration configured — use the manual workflow.' }); return; }
    setChecking(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/claims/${claim.id}/integrations/${integration.integrationId}/check-eligibility`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.reason || 'Check failed');
      setEligibility({ ...data, via: integration.insurerName ?? integration.adapterKey });
      reload();
    } catch (e) {
      setEligibility({ error: e instanceof Error ? e.message : 'Eligibility check failed' });
    } finally { setChecking(false); }
  };

  if (loading) return <div className="flex justify-center py-10"><LoaderCircle className="h-5 w-5 animate-spin" /></div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Insurer integrations</h3>
        <button disabled={checking} onClick={checkEligibility} className="rounded-full border border-card-border px-3 py-1.5 text-xs disabled:opacity-50">
          {checking ? 'Checking…' : 'Check eligibility'}
        </button>
      </div>

      {eligibility && (
        <div className={`rounded-xl border p-3 text-sm ${eligibility.eligible === true ? 'border-green-300 bg-green-50' : eligibility.eligible === false ? 'border-red-300 bg-red-50' : 'border-card-border'}`}>
          <p className="font-medium">
            {eligibility.eligible === true ? 'Eligible' : eligibility.eligible === false ? 'Not eligible' : 'Manual review required'}
            {eligibility.via && <span className="ml-1 text-xs text-muted-foreground">via {eligibility.via}</span>}
          </p>
          {(eligibility.reason || eligibility.error) && <p className="text-xs text-muted-foreground">{eligibility.reason || eligibility.error}</p>}
          {(eligibility.externalClaimId || eligibility.reference) && <p className="text-xs">Ref: {eligibility.externalClaimId ?? eligibility.reference}</p>}
        </div>
      )}

      <div className="grid gap-2 md:grid-cols-2">
        {(caps?.integrations ?? []).map((i: any) => <IntegrationCapabilityCard key={i.integrationId} integration={i} />)}
        {caps?.fallback && <IntegrationCapabilityCard integration={{ ...caps.fallback, integrationId: 'manual', adapterKey: 'manual', status: 'fallback', insurerName: 'Manual fallback', integrationType: 'manual' }} />}
      </div>

      <ExternalClaimReference claimId={claim.id} integrations={caps?.integrations ?? []} onChanged={load} />
      <IntegrationHistory references={refs} events={events} />
    </div>
  );
}
