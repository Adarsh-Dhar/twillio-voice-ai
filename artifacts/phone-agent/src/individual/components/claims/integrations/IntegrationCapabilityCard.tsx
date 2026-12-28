const CAP_LABELS: [string, string][] = [
  ['eligibility', 'Eligibility'],
  ['preAuthorization', 'Pre-authorization'],
  ['claimSubmission', 'Claim submission'],
  ['documentUpload', 'Document upload'],
  ['claimStatus', 'Claim status'],
  ['supplementaryDocuments', 'Supplementary documents'],
  ['settlementDetails', 'Settlement details'],
];

export function IntegrationCapabilityCard({ integration }: { integration: any }) {
  const caps = integration.capabilities ?? {};
  const supported = CAP_LABELS.filter(([k]) => caps[k]).map(([, l]) => l);
  return (
    <div className="rounded-xl border border-card-border p-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium">{integration.insurerName ?? integration.adapterKey}</p>
        <span className={`text-[10px] uppercase ${integration.status === 'active' ? 'text-green-600' : 'text-muted-foreground'}`}>{integration.status}</span>
      </div>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {integration.integrationType} · {integration.adapterKey}
        {integration.environment ? ` · ${integration.environment}` : ''}
      </p>
      <div className="mt-2 flex flex-wrap gap-1">
        {supported.length === 0 && <span className="text-xs text-muted-foreground">No automated capabilities — manual workflow applies.</span>}
        {supported.map((c) => (
          <span key={c} className="rounded-full bg-muted px-2 py-0.5 text-[10px]">{c}</span>
        ))}
      </div>
    </div>
  );
}
