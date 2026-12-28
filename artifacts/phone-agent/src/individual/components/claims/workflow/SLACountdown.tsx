import { useState } from 'react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';

function SlaButton({ claimId, slaId, action, onDone }: { claimId: string; slaId: string; action: 'pause' | 'resume'; onDone: () => void }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <button
      disabled={busy}
      className="text-[11px] underline disabled:opacity-50"
      onClick={async () => {
        setBusy(true);
        try {
          const res = await apiFetch(`${API_BASE_URL}/claims/${claimId}/workflow/slas/${slaId}/${action}`, { method: 'POST' });
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Failed');
          toast({ description: `SLA ${action === 'pause' ? 'paused' : 'resumed'}.` });
          onDone();
        } catch (e) {
          toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Failed' });
        } finally { setBusy(false); }
      }}
    >{action === 'pause' ? 'Pause' : 'Resume'}</button>
  );
}

export function SLACountdown({ clock, onChanged }: { clock: any; onChanged?: () => void }) {
  const due = clock.dueAt ? new Date(clock.dueAt) : null;
  const ms = due ? due.getTime() - Date.now() : 0;
  const breached = clock.status === 'breached' || (clock.status === 'running' && ms < 0);
  const abs = Math.abs(ms);
  const h = Math.floor(abs / 3600_000);
  const m = Math.floor((abs % 3600_000) / 60_000);
  const label = clock.status === 'paused' ? 'paused'
    : breached ? `breached ${h}h ${m}m ago`
    : `due in ${h}h ${m}m`;
  return (
    <div className={`rounded-lg border px-3 py-2 text-xs ${breached ? 'border-red-300 bg-red-50 text-red-700' : 'border-card-border'}`}>
      <div className="flex items-center justify-between">
        <span className="font-medium">{clock.label ?? 'SLA'}</span>
        <span className={breached ? 'font-semibold' : 'text-muted-foreground'}>{label}</span>
      </div>
      <p className="mt-0.5 text-muted-foreground">{clock.status} · due {due?.toLocaleString()}</p>
      {(clock.status === 'running' || clock.status === 'paused') && onChanged && (
        <div className="mt-1">
          <SlaButton claimId={clock.claimId} slaId={clock.id} action={clock.status === 'running' ? 'pause' : 'resume'} onDone={onChanged} />
        </div>
      )}
    </div>
  );
}
