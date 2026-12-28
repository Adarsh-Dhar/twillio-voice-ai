export interface EvidenceRequirement {
  id: string;
  code: string;
  title: string;
  description?: string | null;
  status: 'missing' | 'requested' | 'uploaded' | 'verified' | 'rejected' | 'not_applicable' | string;
  dueAt?: string | null;
  responsiblePartyId?: string | null;
  sourceFileId?: string | null;
  source?: string;
}

const STATUS_STYLE: Record<string, string> = {
  missing: 'bg-red-100 text-red-800',
  requested: 'bg-amber-100 text-amber-800',
  uploaded: 'bg-blue-100 text-blue-800',
  verified: 'bg-green-100 text-green-800',
  rejected: 'bg-red-100 text-red-800',
  not_applicable: 'bg-muted text-muted-foreground',
};

export function EvidenceChecklist({ items, parties }: {
  items: EvidenceRequirement[];
  parties: { id: string; name: string }[];
}) {
  if (!items.length) return null;
  const partyName = (id?: string | null) => parties.find((p) => p.id === id)?.name;
  return (
    <div className="mt-4">
      <h4 className="text-sm font-semibold">Evidence checklist</h4>
      <ul className="mt-2 space-y-1.5">
        {items.map((e) => (
          <li key={e.id} className="flex items-center justify-between gap-2 rounded-lg border border-card-border px-3 py-2 text-sm">
            <div>
              <p>{e.title}</p>
              <p className="text-xs text-muted-foreground">
                {partyName(e.responsiblePartyId) && `with ${partyName(e.responsiblePartyId)} · `}
                {e.dueAt && `due ${new Date(e.dueAt).toLocaleDateString()} · `}
                {e.source === 'ai_proposed' ? 'AI-proposed' : e.source}
              </p>
            </div>
            <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_STYLE[e.status] ?? 'bg-muted'}`}>{e.status.replace(/_/g, ' ')}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
