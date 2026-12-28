import { useEffect, useState } from 'react';
import { useParams } from 'wouter';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';
import { AppLayout } from '@/individual/components/layout';
import { useSharedState } from '@/hooks/useSharedState';
import { ClaimWorkspace } from '@/individual/components/claims/ClaimWorkspace';

export function ClaimDetailPage() {
  const { prefsOpen, setPrefsOpen, currentDate } = useSharedState();
  const { claimId } = useParams<{ claimId: string }>();
  const url = `${API_BASE_URL}/claims/${claimId}`;
  const { toast } = useToast();
  const [claim, setClaim] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  const load = () => apiFetch(url).then((r) => (r.ok ? r.json() : null)).then(setClaim).catch(() => {});
  useEffect(() => {
    void load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [claimId]);

  const send = async (path: string, method: string, body?: object | FormData) => {
    setBusy(true);
    try {
      const json = body && !(body instanceof FormData);
      const res = await apiFetch(url + path, { method, headers: json ? { 'Content-Type': 'application/json' } : undefined, body: json ? JSON.stringify(body) : (body as FormData) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Request failed');
      await load();
      return true;
    } catch (err) {
      toast({ variant: 'destructive', description: err instanceof Error ? err.message : 'Request failed' });
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppLayout title="Claim" onPrefsOpen={() => setPrefsOpen(true)} currentDate={currentDate} prefsOpen={prefsOpen} onPrefsClose={() => setPrefsOpen(false)}>
      {!claim ? (
        <p className="p-5 text-sm">Loading claim…</p>
      ) : (
        <ClaimWorkspace claim={claim} send={send} busy={busy} reload={load} />
      )}
    </AppLayout>
  );
}
