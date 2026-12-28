import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { Link } from 'wouter';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';
import { OverviewTab } from './tabs/OverviewTab';
import { EvidenceTab } from './tabs/EvidenceTab';
import { PolicyTab } from './tabs/PolicyTab';
import { ActionsTab } from './tabs/ActionsTab';
import { PartiesTab } from './tabs/PartiesTab';
import { DisputesTab } from './tabs/DisputesTab';
import { ReadinessTab } from './readiness/ReadinessTab';
import { WorkflowTab } from './workflow/WorkflowTab';
import { ValuationTab } from './valuation/ValuationTab';
import { CoordinationTab } from './coordination/CoordinationTab';
import { IntegrationsTab } from './integrations/IntegrationsTab';
import { ClaimCopilotPanel } from './copilot/ClaimCopilotPanel';

const TABS = ['overview', 'readiness', 'workflow', 'valuation', 'coordination', 'integrations', 'evidence', 'policy', 'actions', 'parties', 'disputes'] as const;
type Tab = (typeof TABS)[number];

export function ClaimWorkspace({ claim, send, busy, reload }: {
  claim: any;
  send: (path: string, method: string, body?: object | FormData) => Promise<boolean>;
  busy: boolean;
  reload: () => void;
}) {
  const [tab, setTab] = useState<Tab>('overview');
  const [copilotOpen, setCopilotOpen] = useState(false);
  const { toast } = useToast();
  const analysis = claim.analysis;

  // Opens a claim document through the authenticated endpoint; PDFs open at the cited page.
  const openDocument = async (file: { id: string; filename?: string; mimeType?: string }, page?: number | null) => {
    const res = await apiFetch(`${API_BASE_URL}/claims/${claim.id}/documents/${file.id}`);
    if (!res.ok) { toast({ variant: 'destructive', description: 'Could not open the source document.' }); return; }
    const blob = await res.blob();
    const isPdf = (file.mimeType ?? res.headers.get('content-type') ?? '').includes('pdf') || /\.pdf$/i.test(file.filename ?? '');
    const href = URL.createObjectURL(blob);
    if (isPdf) {
      const win = window.open('', '_blank');
      if (win) win.location.href = page ? `${href}#page=${page}` : href;
      else window.open(href, '_blank');
    } else {
      Object.assign(document.createElement('a'), { href, download: file.filename ?? 'document' }).click();
    }
  };
  const activeActions = (claim.actions ?? []).filter((a: any) => a.status === 'active' || a.status === 'proposed').length;

  return (
    <div className="flex min-h-0 flex-1">
      <div className="mx-auto w-full max-w-3xl p-5">
        <Link href="/claims" className="text-xs underline">← My claims</Link>
        <div className="mt-2 flex items-start justify-between gap-2">
          <div>
            <h1 className="text-xl font-bold">{claim.contact.name} · {claim.claimNumber || 'Claim'}</h1>
            <p className="text-xs text-muted-foreground">
              {claim.status?.replace(/_/g, ' ')}
              {claim.claimAmount != null && ` · claimed ${claim.claimAmount}`}
              {claim.settlementAmount != null && ` · settled ${claim.settlementAmount}`}
              {activeActions > 0 && ` · ${activeActions} open action${activeActions === 1 ? '' : 's'}`}
            </p>
          </div>
          <button className="flex items-center gap-1 rounded-full border border-card-border px-3 py-1.5 text-xs" onClick={() => setCopilotOpen(!copilotOpen)}>
            <Sparkles className="h-3.5 w-3.5" /> Copilot
          </button>
        </div>
        <button className="mt-1 text-xs underline" onClick={() => send('/archive', 'POST', { archived: !claim.archivedAt })}>{claim.archivedAt ? 'Restore claim' : 'Archive claim'}</button>
        {claim.archivedAt && <button className="ml-3 text-xs underline" onClick={async () => window.confirm('Permanently delete this claim, its documents and timeline?') && (await apiFetch(`${API_BASE_URL}/claims/${claim.id}`, { method: 'DELETE' })).ok && window.history.back()}>Delete permanently</button>}

        <nav className="mt-4 flex gap-1 overflow-x-auto border-b border-card-border">
          {TABS.map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`whitespace-nowrap px-3 py-2 text-sm capitalize ${tab === t ? 'border-b-2 border-foreground font-semibold' : 'text-muted-foreground'}`}
            >
              {t}
              {t === 'actions' && activeActions > 0 && <span className="ml-1 rounded-full bg-primary px-1.5 text-[10px] text-primary-foreground">{activeActions}</span>}
              {t === 'evidence' && (claim.evidenceRequirements ?? []).some((e: any) => e.status === 'missing' || e.status === 'requested') && <span className="ml-1 rounded-full bg-amber-500 px-1.5 text-[10px] text-white">!</span>}
            </button>
          ))}
        </nav>

        <div className="mt-4">
          {tab === 'overview' && <OverviewTab claim={claim} analysis={analysis} send={send} busy={busy} />}
          {tab === 'readiness' && <ReadinessTab claim={claim} reload={reload} />}
          {tab === 'workflow' && <WorkflowTab claim={claim} reload={reload} />}
          {tab === 'valuation' && <ValuationTab claim={claim} reload={reload} />}
          {tab === 'coordination' && <CoordinationTab claim={claim} reload={reload} />}
          {tab === 'integrations' && <IntegrationsTab claim={claim} reload={reload} />}
          {tab === 'evidence' && <EvidenceTab claim={claim} analysis={analysis} reload={reload} />}
          {tab === 'policy' && <PolicyTab claim={claim} />}
          {tab === 'actions' && <ActionsTab claim={claim} reload={reload} />}
          {tab === 'parties' && <PartiesTab claim={claim} reload={reload} />}
          {tab === 'disputes' && <DisputesTab claim={claim} reload={reload} send={send} busy={busy} />}
        </div>
      </div>
      <ClaimCopilotPanel
        claimId={claim.id}
        open={copilotOpen}
        onClose={() => setCopilotOpen(false)}
        openDocument={openDocument}
        onNavigate={(t) => setTab(t as Tab)}
      />
    </div>
  );
}
