import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'wouter';
import { LoaderCircle, ShieldCheck, Upload } from 'lucide-react';
import { API_BASE_URL } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';

const API = '/api/share';

export function SharePage() {
  const { token } = useParams<{ token: string }>();
  const { toast } = useToast();
  const [info, setInfo] = useState<any>(null);
  const [status, setStatus] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [done, setDone] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API}/${token}`, { credentials: 'omit' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.error || 'This link is invalid or has expired.'); return; }
      setInfo(data);
      if (data.resourceType === 'claim_status') {
        const s = await fetch(`${API}/${token}/status`, { credentials: 'omit' });
        if (s.ok) setStatus(await s.json());
      }
    } catch {
      setError('Could not load this link.');
    }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  const upload = async () => {
    if (!file) return;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(`${API}/${token}/upload`, { method: 'POST', body: fd, credentials: 'omit' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      setDone(true);
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Upload failed' });
    } finally { setUploading(false); }
  };

  return (
    <div className="flex min-h-dvh items-center justify-center bg-background p-4">
      <div className="w-full max-w-md rounded-2xl border border-card-border bg-card p-6">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-primary" />
          <h1 className="text-lg font-bold">ClaimMate secure link</h1>
        </div>

        {error && <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        {!info && !error && <div className="mt-6 flex justify-center"><LoaderCircle className="h-5 w-5 animate-spin" /></div>}

        {info && !error && (
          <div className="mt-4 space-y-4">
            <div>
              <p className="text-sm font-medium">{info.title ?? info.purpose ?? 'Shared item'}</p>
              {info.detail && <p className="mt-1 text-sm text-muted-foreground">{info.detail}</p>}
              {info.expiresAt && <p className="mt-1 text-xs text-muted-foreground">Link expires {new Date(info.expiresAt).toLocaleString()}</p>}
            </div>

            {status && (
              <div className="rounded-xl border border-card-border p-3 text-sm">
                <p className="font-medium">Claim {status.claimNumber}</p>
                <p className="text-muted-foreground">{status.status?.replace(/_/g, ' ')} · {status.claimType}</p>
                <p className="mt-1 text-xs text-muted-foreground">Updated {new Date(status.updatedAt).toLocaleString()}</p>
              </div>
            )}

            {info.used && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">This link has already been used.</p>}

            {info.permissions?.includes('upload') && !done && !info.used && (
              <div className="space-y-2">
                <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-dashed border-card-border p-6 text-sm hover:bg-muted">
                  <Upload className="h-4 w-4" />
                  {file ? file.name : 'Choose a file to upload'}
                  <input type="file" className="hidden" accept=".pdf,.jpg,.jpeg,.png,.txt,.csv,.docx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
                </label>
                <button
                  disabled={!file || uploading}
                  onClick={upload}
                  className="w-full rounded-full bg-primary py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
                >
                  {uploading ? 'Uploading…' : 'Upload document'}
                </button>
                <p className="text-center text-[11px] text-muted-foreground">PDF, Word, JPG, PNG, TXT or CSV — max 10 MB.</p>
              </div>
            )}

            {done && (
              <div className="rounded-xl bg-green-50 p-4 text-center text-sm text-green-800">
                Document received. Thank you — the claim team has been notified.
              </div>
            )}
          </div>
        )}

        <p className="mt-6 text-center text-[11px] text-muted-foreground">
          This is a single-purpose secure link. It does not grant access to your ClaimMate account.
        </p>
      </div>
    </div>
  );
}
