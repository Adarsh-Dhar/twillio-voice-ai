import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';
import { useState } from 'react';

export function EscalationPanel({ claimId, escalations, onDone }: { claimId: string; escalations: any[]; onDone?: () => void }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  if (!escalations?.length) {
    return <p className="rounded-xl border border-card-border p-3 text-xs text-muted-foreground">No escalation candidates right now.</p>;
  }
  return (
    <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 dark:bg-amber-950/20">
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-semibold">Escalations ({escalations.length})</h4>
        <button
          disabled={busy}
          className="rounded-full border border-card-border px-2 py-1 text-[11px] disabled:opacity-50"
          onClick={async () => {
            setBusy(true);
            try {
              const res = await apiFetch(`${API_BASE_URL}/claims/${claimId}/workflow/escalations/prepare`, { method: 'POST' });
              const data = await res.json().catch(() => ({}));
              if (!res.ok) throw new Error(data.error || 'Failed');
              toast({ description: `${data.proposed ?? 0} escalation action(s) proposed for approval.` });
              onDone?.();
            } catch (e) {
              toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Failed' });
            } finally { setBusy(false); }
          }}
        >Prepare actions</button>
      </div>
      <ul className="mt-2 space-y-1">
        {escalations.slice(0, 8).map((e: any, i: number) => (
          <li key={i} className="text-xs">
            <span className={`mr-1 font-semibold ${e.severity === 'high' ? 'text-red-600' : 'text-amber-600'}`}>{e.severity}</span>
            {e.title}
            {e.dueAt && <span className="text-muted-foreground"> · due {new Date(e.dueAt).toLocaleString()}</span>}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] text-muted-foreground">Proposals only — external contact still requires your approval.</p>
    </div>
  );
}
