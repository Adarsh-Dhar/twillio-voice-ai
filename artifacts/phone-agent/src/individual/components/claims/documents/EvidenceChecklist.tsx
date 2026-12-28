export interface EvidenceRequirement {
  id: string;
  code: string;
  title: string;
  description?: string | null;
  status: 'missing' | 'requested' | 'uploaded' | 'verified' | 'rejected' | 'not_applicable' | string;
  dueAt?: string | null;
  responsiblePartyId?: string | null;
  sourceFileId?: string | null;
  sourceFile?: { id: string; filename: string; mimeType?: string } | null;
  reviewNotes?: string | null;
  source?: string;
}

export interface ClaimFileRef {
  id: string;
  filename: string;
  mimeType?: string;
}

export interface ClaimPartyRef {
  id: string;
  name: string;
  role?: string;
}

const STATUS_STYLE: Record<string, string> = {
  missing: 'bg-red-100 text-red-800',
  requested: 'bg-amber-100 text-amber-800',
  uploaded: 'bg-blue-100 text-blue-800',
  verified: 'bg-green-100 text-green-800',
  rejected: 'bg-red-100 text-red-800',
  not_applicable: 'bg-muted text-muted-foreground',
};

const smallBtn = 'rounded-full border border-card-border px-2.5 py-1 text-xs disabled:opacity-50';
const smallInput = 'rounded-lg border border-card-border bg-background px-2 py-1 text-xs text-foreground';

export function EvidenceChecklist({ items, parties, files, busy, onAction, openDocument }: {
  items: EvidenceRequirement[];
  parties: ClaimPartyRef[];
  files: ClaimFileRef[];
  busy: boolean;
  /** Calls the evidence API, e.g. onAction(item, 'verify') or onAction(item, 'link-document', { sourceFileId }). */
  onAction: (item: EvidenceRequirement, action: string, body?: object) => void;
  openDocument: (file: ClaimFileRef, page?: number | null) => void;
}) {
  if (!items.length) return null;
  const partyName = (id?: string | null) => parties.find((p) => p.id === id)?.name;

  const reject = (item: EvidenceRequirement) => {
    const reason = window.prompt('Why is this evidence being rejected?');
    if (reason?.trim()) onAction(item, 'reject', { reason: reason.trim() });
  };

  return (
    <div className="mt-4">
      <h4 className="text-sm font-semibold">Evidence checklist</h4>
      <ul className="mt-2 space-y-2">
        {items.map((e) => {
          const linkedFile = e.sourceFile ?? files.find((f) => f.id === e.sourceFileId) ?? null;
          const needsApproval = e.source === 'ai_proposed';
          const canVerify = !!e.sourceFileId && e.status !== 'verified';
          return (
            <li key={e.id} className="rounded-lg border border-card-border px-3 py-2 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p>{e.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {partyName(e.responsiblePartyId) && `with ${partyName(e.responsiblePartyId)} · `}
                    {e.dueAt && `due ${new Date(e.dueAt).toLocaleDateString()} · `}
                    {needsApproval ? 'AI-proposed · needs approval' : e.source}
                    {e.reviewNotes ? ` · ${e.reviewNotes}` : ''}
                  </p>
                </div>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${STATUS_STYLE[e.status] ?? 'bg-muted'}`}>{e.status.replace(/_/g, ' ')}</span>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-2">
                {needsApproval && (
                  <button className={smallBtn} disabled={busy} onClick={() => onAction(e, 'approve')}>Approve</button>
                )}

                <select
                  className={smallInput}
                  value={e.responsiblePartyId ?? ''}
                  disabled={busy}
                  aria-label="Responsible party"
                  onChange={(ev) => onAction(e, '', { responsiblePartyId: ev.target.value || null })}
                >
                  <option value="">Unassigned</option>
                  {parties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>

                <input
                  type="date"
                  className={smallInput}
                  defaultValue={e.dueAt ? new Date(e.dueAt).toISOString().slice(0, 10) : ''}
                  disabled={busy}
                  aria-label="Due date"
                  onBlur={(ev) => {
                    const v = ev.target.value;
                    if ((e.dueAt ? new Date(e.dueAt).toISOString().slice(0, 10) : '') !== v) {
                      onAction(e, '', { dueAt: v || null });
                    }
                  }}
                />

                {linkedFile && (
                  <button className={`${smallBtn} underline`} onClick={() => openDocument(linkedFile)}>
                    {linkedFile.filename}
                  </button>
                )}

                <select
                  className={smallInput}
                  value=""
                  disabled={busy || !files.length}
                  aria-label="Link document"
                  onChange={(ev) => {
                    if (ev.target.value) onAction(e, 'link-document', { sourceFileId: ev.target.value });
                    ev.target.value = '';
                  }}
                >
                  <option value="">{e.sourceFileId ? 'Replace document…' : 'Link document…'}</option>
                  {files.map((f) => <option key={f.id} value={f.id}>{f.filename}</option>)}
                </select>

                {canVerify && (
                  <button className={smallBtn} disabled={busy} onClick={() => onAction(e, 'verify')}>Verify</button>
                )}
                {e.status !== 'verified' && e.status !== 'rejected' && e.status !== 'not_applicable' && (
                  <>
                    <button className={smallBtn} disabled={busy} onClick={() => reject(e)}>Reject</button>
                    <button className={smallBtn} disabled={busy} onClick={() => onAction(e, 'not-applicable')}>N/A</button>
                  </>
                )}
                {e.status === 'rejected' && (
                  <button className={smallBtn} disabled={busy} onClick={() => onAction(e, 'verify')}>Re-verify</button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
