export function IntegrationHistory({ references, events }: { references: any[]; events: any[] }) {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div>
        <h4 className="mb-2 text-sm font-semibold">Claim references</h4>
        {!references?.length ? <p className="text-xs text-muted-foreground">None recorded.</p> : (
          <ul className="space-y-1">
            {references.map((r: any) => (
              <li key={r.id} className="rounded-lg border border-card-border px-3 py-2 text-xs">
                <span className="font-medium">{r.externalClaimId}</span>
                {r.externalPolicyId && <span className="ml-2 text-muted-foreground">policy {r.externalPolicyId}</span>}
                {r.externalStatus && <span className="ml-2 text-muted-foreground">· {r.externalStatus}</span>}
                <span className="ml-2 text-muted-foreground">via {r.integration?.adapterKey ?? 'integration'}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h4 className="mb-2 text-sm font-semibold">Integration events</h4>
        {!events?.length ? <p className="text-xs text-muted-foreground">No events received yet.</p> : (
          <ul className="max-h-48 space-y-1 overflow-y-auto">
            {events.map((e: any) => (
              <li key={e.id} className="rounded-lg border border-card-border px-3 py-2 text-xs">
                <span className={`mr-1 font-semibold ${e.processingStatus === 'failed' || e.processingStatus === 'rejected' ? 'text-red-600' : e.processingStatus === 'processed' ? 'text-green-600' : 'text-amber-600'}`}>{e.processingStatus}</span>
                {e.eventType} · {new Date(e.receivedAt).toLocaleString()}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
