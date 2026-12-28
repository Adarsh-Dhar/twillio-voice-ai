import { useCallback, useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { DocumentRequestForm } from './DocumentRequestForm';
import { DocumentRequestList } from './DocumentRequestList';
import { ExternalShareManager } from './ExternalShareManager';
import { AccessGrantManager } from './AccessGrantManager';
import { PartyResponsibilityBoard } from './PartyResponsibilityBoard';
import { CoordinationTimeline } from './CoordinationTimeline';

export function CoordinationTab({ claim, reload }: { claim: any; reload: () => void }) {
  const [requests, setRequests] = useState<any[]>([]);
  const [shares, setShares] = useState<any[]>([]);
  const [grants, setGrants] = useState<any[]>([]);
  const [responsibilities, setResponsibilities] = useState<any[]>([]);
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [timeline, setTimeline] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [r, s, g, resp, tl] = await Promise.all([
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/coordination/requests`),
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/coordination/shares`),
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/coordination/grants`),
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/coordination/responsibilities`),
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/coordination/timeline?limit=50`),
      ]);
      if (r.ok) setRequests(await r.json());
      if (s.ok) setShares(await r.json());
      if (g.ok) setGrants(await g.json());
      if (resp.ok) {
        const d = await resp.json();
        setResponsibilities(d.responsibilities ?? []);
        setSuggestions(d.suggestions ?? []);
      }
      if (tl.ok) setTimeline(await tl.json());
    } finally {
      setLoading(false);
    }
  }, [claim.id]);

  useEffect(() => { load(); }, [load]);

  if (loading) return <div className="flex justify-center py-10"><LoaderCircle className="h-5 w-5 animate-spin" /></div>;

  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold">Coordination</h3>
      <DocumentRequestForm claimId={claim.id} parties={claim.parties ?? []} onDone={load} />
      <DocumentRequestList requests={requests} claimId={claim.id} onChanged={load} />
      <ExternalShareManager shares={shares} claimId={claim.id} onChanged={load} />
      <AccessGrantManager grants={grants} parties={claim.parties ?? []} claimId={claim.id} onChanged={load} />
      <PartyResponsibilityBoard responsibilities={responsibilities} suggestions={suggestions} />
      <CoordinationTimeline events={timeline} />
    </div>
  );
}
