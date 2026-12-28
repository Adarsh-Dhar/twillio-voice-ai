const STATUS_ICON: Record<string, string> = {
  completed: '✓',
  active: '●',
  pending: '○',
  skipped: '–',
  blocked: '⊘',
};

export function WorkflowStageTimeline({ steps, currentStage, instanceSteps }: { steps: any[]; currentStage: string | null; instanceSteps?: any[] }) {
  const sorted = [...(steps ?? [])].sort((a, b) => a.sequence - b.sequence);
  return (
    <ol className="space-y-1">
      {sorted.map((s: any) => {
        const instep = (instanceSteps ?? []).find((i: any) => i.stepCode === s.stepCode);
        const status = instep?.status ?? (s.stepCode === currentStage ? 'active' : 'pending');
        return (
          <li key={s.stepCode} className={`flex items-center gap-2 rounded-lg border border-card-border px-3 py-2 text-sm ${status === 'skipped' ? 'opacity-50' : ''}`}>
            <span className={status === 'completed' ? 'text-green-600' : status === 'active' ? 'text-blue-600' : 'text-muted-foreground'}>
              {STATUS_ICON[status] ?? '○'}
            </span>
            <div className="min-w-0 flex-1">
              <p className={`font-medium ${status === 'skipped' ? 'line-through' : ''}`}>{s.name}</p>
              <p className="text-xs text-muted-foreground">
                {s.stepCode}
                {s.triggerType && ` · trigger: ${s.triggerType}`}
                {s.slaHours && ` · SLA ${s.slaHours}h`}
              </p>
            </div>
            <span className="text-[10px] uppercase text-muted-foreground">{status}</span>
          </li>
        );
      })}
    </ol>
  );
}
