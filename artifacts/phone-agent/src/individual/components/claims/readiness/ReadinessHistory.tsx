export function ReadinessHistory({ history }: { history: any[] }) {
  if (!history?.length) return null;
  return (
    <div>
      <h4 className="mb-2 text-sm font-semibold">Assessment history</h4>
      <ul className="space-y-1">
        {history.map((h: any) => (
          <li key={h.id} className="flex items-center justify-between rounded-lg border border-card-border px-3 py-2 text-xs">
            <span>v{h.assessmentVersion} · {String(h.readinessStatus).replace(/_/g, ' ')} · {h.readinessScore}/100</span>
            <span className="text-muted-foreground">{h.blockerCount} blockers · {new Date(h.createdAt).toLocaleString()}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
