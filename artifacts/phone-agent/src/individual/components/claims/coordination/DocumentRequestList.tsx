import { useState } from 'react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';

const STATUS_STYLE: Record<string, string> = {
  open: 'text-blue-600',
  fulfilled: 'text-green-600',
  cancelled: 'text-muted-foreground',
  expired: 'text-red-600',
};

const DELIVERY_STYLE: Record<string, string> = {
  queued: 'text-muted-foreground',
  sent: 'text-blue-600',
  delivered: 'text-green-600',
  failed: 'text-red-600',
  unknown: 'text-amber-600',
};

export function DocumentRequestList({ requests, claimId, onChanged }: { requests: any[]; claimId: string; onChanged: () => void }) {
  const { toast } = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [shareUrl, setShareUrl] = useState<Record<string, string>>({});

  const act = async (id: string, action: 'share' | 'cancel' | 'deliver') => {
    setBusyId(id);
    try {
      const res = await apiFetch(`${API_BASE_URL}/claims/${claimId}/coordination/requests/${id}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed');
      if (action === 'share') {
        const url = `${window.location.origin}/share/${data.token ?? data.shareId}`;
        setShareUrl((m) => ({ ...m, [id]: data.url ?? url }));
      }
      if (action === 'deliver') {
        const results = Array.isArray(data.results) ? data.results : [];
        const sent = results.filter((r: any) => r.ok).map((r: any) => r.channel);
        const failed = results.filter((r: any) => !r.ok && !/not authorized/.test(r.reason ?? '')).map((r: any) => `${r.channel}: ${r.reason}`);
        if (sent.length) {
          toast({ description: `Link sent via ${sent.join(' and ')}.` });
        } else {
          toast({ variant: 'destructive', description: failed[0] ?? 'No permitted delivery channel — share the link manually.' });
        }
      } else {
        toast({ description: action === 'share' ? 'Secure link created — copy it now.' : 'Request cancelled.' });
      }
      onChanged();
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Failed' });
    } finally { setBusyId(null); }
  };

  if (!requests?.length) return <p className="text-xs text-muted-foreground">No document requests yet.</p>;
  return (
    <ul className="space-y-1">
      {requests.map((r: any) => (
        <li key={r.id} className="rounded-lg border border-card-border px-3 py-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="font-medium">{r.title}</p>
              <p className="text-muted-foreground">
                {r.status}
                {r.dueAt && ` · due ${new Date(r.dueAt).toLocaleDateString()}`}
                {r.fulfilledAt && ` · fulfilled ${new Date(r.fulfilledAt).toLocaleDateString()}`}
              </p>
            </div>
            <span className={`font-semibold uppercase ${STATUS_STYLE[r.status] ?? ''}`}>{r.status}</span>
          </div>
          {(r.deliveries ?? []).length > 0 && (
            <ul className="mt-1 space-y-0.5">
              {r.deliveries.slice(0, 4).map((d: any) => (
                <li key={d.id} className="text-[11px] text-muted-foreground">
                  {d.channel} via {d.provider}: <span className={`font-medium ${DELIVERY_STYLE[d.status] ?? ''}`}>{d.status.replace(/_/g, ' ')}</span>
                  {d.recipientMasked && ` → ${d.recipientMasked}`}
                  {d.sentAt && ` · sent ${new Date(d.sentAt).toLocaleString()}`}
                  {d.status === 'failed' && d.lastError && ` · ${String(d.lastError).slice(0, 80)}`}
                </li>
              ))}
            </ul>
          )}
          {(r.status === 'pending' || r.status === 'shared' || r.status === 'open') && (
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <button disabled={busyId === r.id} onClick={() => act(r.id, 'share')} className="rounded-full border border-card-border px-2 py-0.5 text-[11px] disabled:opacity-50">Create secure link</button>
              <button disabled={busyId === r.id} onClick={() => act(r.id, 'deliver')} className="rounded-full border border-card-border px-2 py-0.5 text-[11px] disabled:opacity-50">Send via email/SMS</button>
              <button disabled={busyId === r.id} onClick={() => act(r.id, 'cancel')} className="rounded-full border border-card-border px-2 py-0.5 text-[11px] disabled:opacity-50">Cancel</button>
            </div>
          )}
          {shareUrl[r.id] && (
            <div className="mt-1.5 flex items-center gap-2">
              <input readOnly value={shareUrl[r.id]} className="w-full rounded bg-muted px-2 py-1 text-[11px]" onFocus={(e) => e.target.select()} />
              <button className="text-[11px] underline" onClick={() => navigator.clipboard.writeText(shareUrl[r.id])}>Copy</button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
