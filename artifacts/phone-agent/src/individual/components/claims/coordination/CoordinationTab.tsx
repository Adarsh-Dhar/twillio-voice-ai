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
  const [autoApproval, setAutoApproval] = useState<{ enabled: boolean; approvedAt: string | null } | null>(null);
  const [autoBusy, setAutoBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [r, s, g, resp, tl, ap] = await Promise.all([
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/coordination/requests`),
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/coordination/shares`),
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/coordination/grants`),
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/coordination/responsibilities`),
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/coordination/timeline?limit=50`),
        apiFetch(`${API_BASE_URL}/claims/${claim.id}/coordination/auto-approval`),
      ]);
      if (ap.ok) setAutoApproval(await ap.json());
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

  const toggleAutoApproval = async () => {
    if (!autoApproval) return;
    setAutoBusy(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/claims/${claim.id}/coordination/auto-approval`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !autoApproval.enabled }),
      });
      if (res.ok) setAutoApproval(await res.json());
    } finally {
      setAutoBusy(false);
    }
  };

  if (loading) return <div className="flex justify-center py-10"><LoaderCircle className="h-5 w-5 animate-spin" /></div>;

  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold">Coordination</h3>
      {autoApproval && (
        <div className="rounded-xl border border-card-border p-3 text-sm">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="font-medium">Automatic coordination</p>
              <p className="text-xs text-muted-foreground">
                {autoApproval.enabled
                  ? 'Enabled — the background worker may create secure upload links and schedule follow-ups for this claim within daily limits.'
                  : 'Off — coordination only runs when you approve a Copilot action or use the buttons below.'}
              </p>
            </div>
            <button
              className="rounded-full border border-card-border px-3 py-1 text-xs disabled:opacity-50"
              disabled={autoBusy}
              onClick={() => void toggleAutoApproval()}
            >
              {autoApproval.enabled ? 'Revoke' : 'Allow'}
            </button>
          </div>
        </div>
      )}
      <DocumentRequestForm claimId={claim.id} parties={claim.parties ?? []} onDone={load} />
      <DocumentRequestList requests={requests} claimId={claim.id} onChanged={load} />
      <ExternalShareManager shares={shares} claimId={claim.id} onChanged={load} />
      <AccessGrantManager grants={grants} parties={claim.parties ?? []} claimId={claim.id} onChanged={load} />
      <PartyResponsibilityBoard responsibilities={responsibilities} suggestions={suggestions} />
      <CoordinationTimeline events={timeline} />
    </div>
  );
}
