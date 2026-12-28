export function WorkflowHistory({ history }: { history: any }) {
  const instances = history?.instances ?? [];
  const slas = history?.slas ?? [];
  if (!instances.length && !slas.length) return <p className="text-xs text-muted-foreground">No workflow history yet.</p>;
  return (
    <div className="space-y-3">
      {instances.map((inst: any) => (
        <div key={inst.id} className="rounded-lg border border-card-border p-3 text-xs">
          <p className="font-medium">{inst.definition?.name ?? 'Workflow'} · {inst.status}</p>
          <p className="text-muted-foreground">started {new Date(inst.startedAt).toLocaleString()}{inst.completedAt && ` · completed ${new Date(inst.completedAt).toLocaleString()}`}</p>
          <ul className="mt-1 space-y-0.5">
            {(inst.steps ?? []).map((s: any) => (
              <li key={s.id} className="flex justify-between">
                <span>{s.stepCode}</span>
                <span className="text-muted-foreground">{s.status}{s.completedAt && ` ${new Date(s.completedAt).toLocaleDateString()}`}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {slas.length > 0 && (
        <div>
          <h5 className="mb-1 text-xs font-semibold">SLA clocks</h5>
          <ul className="space-y-0.5">
            {slas.slice(0, 10).map((c: any) => (
              <li key={c.id} className="text-xs text-muted-foreground">
                {c.label ?? 'SLA'} — {c.status} · due {c.dueAt ? new Date(c.dueAt).toLocaleString() : '—'}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
