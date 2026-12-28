const KIND_LABEL: Record<string, string> = {
  event: 'Event', request: 'Request', share: 'Share', grant: 'Access', upload: 'Upload', workflow: 'Workflow',
};

export function CoordinationTimeline({ events }: { events: any[] }) {
  if (!events?.length) return <p className="text-xs text-muted-foreground">No coordination activity yet.</p>;
  return (
    <div>
      <h4 className="mb-2 text-sm font-semibold">Coordination timeline</h4>
      <ol className="relative space-y-2 border-l border-card-border pl-4">
        {events.map((e: any, i: number) => (
          <li key={e.id ?? i} className="relative text-xs">
            <span className="absolute -left-[21px] top-1 h-2 w-2 rounded-full bg-primary" />
            <p className="font-medium">{e.summary ?? e.title ?? KIND_LABEL[e.kind] ?? 'Activity'}</p>
            <p className="text-muted-foreground">{new Date(e.at ?? e.createdAt ?? e.timestamp).toLocaleString()}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
