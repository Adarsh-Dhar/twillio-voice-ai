import { useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';
import { EvidenceChecklist, type EvidenceRequirement } from '../documents/EvidenceChecklist';
import { ExtractedFactCard } from '../documents/ExtractedFactCard';

const button = 'rounded-full border border-card-border px-4 py-2 text-sm disabled:opacity-50';
const input = 'w-full rounded-xl border border-card-border bg-background px-3 py-2 text-sm text-foreground';

export function EvidenceTab({ claim, analysis, reload }: { claim: any; analysis: any; reload: () => void }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const send = async (path: string, method: string, body?: object | FormData) => {
    setBusy(true);
    try {
      const json = body && !(body instanceof FormData);
      const res = await apiFetch(`${API_BASE_URL}/claims/${claim.id}${path}`, {
        method,
        headers: json ? { 'Content-Type': 'application/json' } : undefined,
        body: json ? JSON.stringify(body) : (body as FormData),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Request failed');
      reload();
      return true;
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Request failed' });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const openDocument = async (file: { id: string; filename: string }, page?: number | null) => {
    const isPdf = /\.pdf$/i.test(file.filename);
    const tab = isPdf ? window.open('', '_blank') : null;
    const res = await apiFetch(`${API_BASE_URL}/claims/${claim.id}/documents/${file.id}`);
    if (!res.ok) { tab?.close(); toast({ variant: 'destructive', description: 'Could not open the file.' }); return; }
    const href = URL.createObjectURL(await res.blob());
    if (tab) tab.location.href = page ? `${href}#page=${page}` : href;
    else Object.assign(document.createElement('a'), { href, download: file.filename }).click();
  };

  const evidenceAction = (item: EvidenceRequirement, action: string, body?: object) => {
    const base = `/evidence/${item.id}`;
    if (!action) return send(base, 'PATCH', body ?? {});
    return send(`${base}/${action}`, 'POST', body ?? {});
  };

  const evidence: EvidenceRequirement[] = claim.evidenceRequirements ?? [];
  const facts = claim.extractedFacts ?? [];

  return (
    <div>
      <h3 className="text-sm font-semibold">Documents & evidence</h3>
      <p className="text-xs text-muted-foreground">Sent to Google Gemini for analysis. Verify results against the originals; this is not legal or medical advice.</p>

      <div className="mt-2 space-y-1">
        {(claim.files ?? []).map((f: any) => (
          <p key={f.id} className="text-sm">
            <button className="underline" onClick={() => openDocument(f)}>{f.filename}</button>
            <span className="text-xs text-muted-foreground">
              {' '}{f.documentType?.replace(/_/g, ' ') ?? ''}{f.pageCount ? ` · ${f.pageCount}p` : ''}{f.processingStatus && f.processingStatus !== 'completed' ? ` · ${f.processingStatus}` : ''}
            </span>{' '}
            <button className="text-xs underline" onClick={() => window.confirm(`Delete ${f.filename}?`) && send(`/documents/${f.id}`, 'DELETE')}>Delete</button>
          </p>
        ))}
      </div>

      <input ref={fileRef} type="file" aria-label="Add document" accept=".pdf,.docx,.jpg,.jpeg,.png,.txt,.csv" className="mt-2 text-sm" onChange={(e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const body = new FormData();
        body.append('file', file);
        void send('/documents', 'POST', body);
        e.target.value = '';
      }} />
      <button className={`mt-2 flex items-center gap-2 ${button}`} disabled={busy || !(claim.files ?? []).length} onClick={() => send('/analyze', 'POST')}>
        {busy && <LoaderCircle className="h-4 w-4 animate-spin" />}Analyze documents
      </button>

      <EvidenceChecklist
        items={evidence}
        parties={claim.parties ?? []}
        files={claim.files ?? []}
        busy={busy}
        onAction={evidenceAction}
        openDocument={openDocument}
      />

      {analysis && (
        <div className="mt-4">
          <p className="text-sm">{analysis.summary}</p>
          {analysis.rejectionReason && <p className="mt-2 text-sm"><b>Rejection reason:</b> {analysis.rejectionReason}</p>}
          {analysis.missingDocuments?.length > 0 && (
            <div className="mt-3">
              <h4 className="text-sm font-semibold">Missing documents</h4>
              <ul className="mt-1 list-disc pl-5 text-sm">{analysis.missingDocuments.map((t: string, i: number) => <li key={i}>{t}</li>)}</ul>
            </div>
          )}
          {analysis.clauses?.length > 0 && (
            <div className="mt-3">
              <h4 className="text-sm font-semibold">Policy clauses</h4>
              {analysis.clauses.map((c: any, i: number) => {
                const f = (claim.files ?? []).find((x: any) => x.filename === c.file);
                return (
                  <div key={i} className="mt-2 text-sm">
                    <p>“{c.quote}”</p>
                    <p className="text-xs text-muted-foreground">AI explanation: {c.meaning}</p>
                    <button className="text-xs underline" disabled={!f} onClick={() => openDocument(f, c.page)}>{c.file}{c.page ? `, page ${c.page}` : ''}</button>
                    <span className="text-xs"> · {c.verified ? 'quote found in file' : c.verified === false ? 'quote NOT found in file' : 'check against the original'}</span>
                  </div>
                );
              })}
            </div>
          )}
          {analysis.deadlines?.length > 0 && (
            <div className="mt-3">
              <h4 className="text-sm font-semibold">Deadlines</h4>
              <ul className="mt-1 list-disc pl-5 text-sm">{analysis.deadlines.map((t: string, i: number) => <li key={i}>{t}</li>)}</ul>
            </div>
          )}
        </div>
      )}

      {facts.length > 0 && (
        <div className="mt-4">
          <h4 className="text-sm font-semibold">Extracted facts</h4>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {facts.map((f: any) => <ExtractedFactCard key={f.id} fact={f} />)}
          </div>
        </div>
      )}
    </div>
  );
}
