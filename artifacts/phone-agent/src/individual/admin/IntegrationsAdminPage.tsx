import { useCallback, useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';

interface IntegrationForm {
  insurerDirectoryId: string;
  integrationType: string;
  adapterKey: string;
  environment: 'sandbox' | 'production';
  capabilities: {
    eligibility: boolean;
    preAuthorization: boolean;
    claimSubmission: boolean;
    documentUpload: boolean;
    claimStatus: boolean;
    supplementaryDocuments: boolean;
    settlementDetails: boolean;
  };
  configuration: Record<string, unknown>;
  credentialReference: string;
  credentialType: string;
}

const EMPTY_CAPS = {
  eligibility: false,
  preAuthorization: false,
  claimSubmission: false,
  documentUpload: false,
  claimStatus: false,
  supplementaryDocuments: false,
  settlementDetails: false,
};

const EMPTY_FORM: IntegrationForm = {
  insurerDirectoryId: '',
  integrationType: 'api',
  adapterKey: '',
  environment: 'sandbox',
  capabilities: { ...EMPTY_CAPS },
  configuration: {},
  credentialReference: '',
  credentialType: 'api_key',
};

const INTEGRATION_TYPES = ['manual', 'voice', 'api', 'edi', 'sftp'];
const CREDENTIAL_TYPES = ['api_key', 'oauth', 'basic', 'certificate', 'portal'];
const CAP_LABELS: Record<keyof IntegrationForm['capabilities'], string> = {
  eligibility: 'Eligibility',
  preAuthorization: 'Pre-authorization',
  claimSubmission: 'Claim submission',
  documentUpload: 'Document upload',
  claimStatus: 'Claim status',
  supplementaryDocuments: 'Supplementary documents',
  settlementDetails: 'Settlement details',
};

const input = 'w-full rounded-xl border border-card-border bg-background px-3 py-2 text-sm text-foreground';
const button = 'rounded-full border border-card-border px-4 py-2 text-sm disabled:opacity-50';

export function IntegrationsAdminPage() {
  const { toast } = useToast();
  const [integrations, setIntegrations] = useState<any[]>([]);
  const [adapters, setAdapters] = useState<string[]>([]);
  const [insurers, setInsurers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<IntegrationForm>(EMPTY_FORM);
  const [configText, setConfigText] = useState('{}');
  const [busy, setBusy] = useState(false);
  const [rotateId, setRotateId] = useState<string | null>(null);
  const [rotateRef, setRotateRef] = useState('');
  const [rotateType, setRotateType] = useState('api_key');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [i, a, d] = await Promise.all([
        apiFetch(`${API_BASE_URL}/admin/integrations`),
        apiFetch(`${API_BASE_URL}/admin/integrations/adapters`),
        apiFetch(`${API_BASE_URL}/admin/insurers`),
      ]);
      if (i.ok) setIntegrations(await i.json());
      if (a.ok) { const j = await a.json(); setAdapters(j.adapters ?? []); }
      if (d.ok) setInsurers(await d.json());
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const setStatus = async (id: string, status: string) => {
    setBusy(true);
    try {
      const r = await apiFetch(`${API_BASE_URL}/admin/integrations/${id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      if (r.ok) { toast({ title: `Integration ${status}` }); await load(); }
      else toast({ title: 'Failed', description: (await r.json().catch(() => ({}))).error, variant: 'destructive' });
    } finally { setBusy(false); }
  };

  const startEdit = async (i: any) => {
    setBusy(true);
    try {
      const r = await apiFetch(`${API_BASE_URL}/admin/integrations/${i.id}`);
      if (!r.ok) { toast({ title: 'Failed to load integration', variant: 'destructive' }); return; }
      const detail = await r.json();
      const caps = { ...EMPTY_CAPS, ...((detail.capabilities ?? {}) as object) };
      setForm({
        insurerDirectoryId: detail.insurerDirectoryId ?? '',
        integrationType: detail.integrationType ?? 'api',
        adapterKey: detail.adapterKey ?? '',
        environment: detail.environment === 'production' ? 'production' : 'sandbox',
        capabilities: caps as IntegrationForm['capabilities'],
        configuration: (detail.configuration ?? {}) as Record<string, unknown>,
        // Credential references are never returned by the API and never
        // editable here — rotation is a separate protected action.
        credentialReference: '',
        credentialType: 'api_key',
      });
      setConfigText(JSON.stringify(detail.configuration ?? {}, null, 2));
      setEditingId(detail.id);
      setShowForm(true);
    } finally { setBusy(false); }
  };

  const cancelForm = () => {
    setShowForm(false);
    setEditingId(null);
    setForm(EMPTY_FORM);
    setConfigText('{}');
  };

  const submit = async () => {
    let configuration: Record<string, unknown>;
    try {
      configuration = JSON.parse(configText || '{}');
      if (typeof configuration !== 'object' || configuration === null || Array.isArray(configuration)) throw new Error('bad');
    } catch {
      toast({ title: 'Invalid configuration JSON', variant: 'destructive' });
      return;
    }
    setBusy(true);
    try {
      if (editingId) {
        // PATCH accepts non-secret configuration only — credentials are
        // rejected by the endpoint and rotated separately.
        const r = await apiFetch(`${API_BASE_URL}/admin/integrations/${editingId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            insurerDirectoryId: form.insurerDirectoryId || null,
            integrationType: form.integrationType,
            adapterKey: form.adapterKey,
            environment: form.environment,
            capabilities: form.capabilities,
            configuration,
          }),
        });
        if (r.ok) {
          toast({ title: 'Integration updated' });
          cancelForm();
          await load();
        } else {
          toast({ title: 'Failed to update integration', description: (await r.json().catch(() => ({}))).error, variant: 'destructive' });
        }
      } else {
        const r = await apiFetch(`${API_BASE_URL}/admin/integrations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...form, configuration }),
        });
        if (r.ok) {
          toast({ title: 'Integration created' });
          cancelForm();
          await load();
        } else {
          toast({ title: 'Failed to create integration', description: (await r.json().catch(() => ({}))).error, variant: 'destructive' });
        }
      }
    } finally { setBusy(false); }
  };

  const rotateCredential = async (id: string) => {
    if (!rotateRef.trim()) {
      toast({ title: 'Enter the new secret-manager reference', variant: 'destructive' });
      return;
    }
    setBusy(true);
    try {
      const r = await apiFetch(`${API_BASE_URL}/admin/integrations/${id}/credentials/rotate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credentialReference: rotateRef.trim(), credentialType: rotateType }),
      });
      if (r.ok) {
        toast({ title: 'Credential reference rotated' });
        setRotateId(null);
        setRotateRef('');
        await load();
      } else {
        toast({ title: 'Rotation failed', description: (await r.json().catch(() => ({}))).error, variant: 'destructive' });
      }
    } finally { setBusy(false); }
  };

  if (loading) return <div className="flex justify-center py-10"><LoaderCircle className="h-5 w-5 animate-spin" /></div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Insurer integrations</h1>
        <button className={button} onClick={() => (showForm ? cancelForm() : (setEditingId(null), setForm(EMPTY_FORM), setConfigText('{}'), setShowForm(true)))}>{showForm ? 'Cancel' : 'New integration'}</button>
      </div>

      {showForm && (
        <div className="rounded-xl border border-card-border p-4">
          <h2 className="mb-3 text-sm font-semibold">{editingId ? 'Edit integration' : 'Create integration'}</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs text-muted-foreground">Insurer directory entry
              <select value={form.insurerDirectoryId} onChange={(e) => setForm({ ...form, insurerDirectoryId: e.target.value })} className={input}>
                <option value="">— none —</option>
                {insurers.map((i) => <option key={i.id} value={i.id}>{i.displayName ?? i.legalName}</option>)}
              </select>
            </label>
            <label className="text-xs text-muted-foreground">Integration type
              <select value={form.integrationType} onChange={(e) => setForm({ ...form, integrationType: e.target.value })} className={input}>
                {INTEGRATION_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
            <label className="text-xs text-muted-foreground">Adapter
              <select value={form.adapterKey} onChange={(e) => setForm({ ...form, adapterKey: e.target.value })} className={input}>
                <option value="">— select —</option>
                {adapters.map((a) => <option key={a} value={a}>{a}</option>)}
              </select>
            </label>
            <label className="text-xs text-muted-foreground">Environment
              <select value={form.environment} onChange={(e) => setForm({ ...form, environment: e.target.value as 'sandbox' | 'production' })} className={input}>
                <option value="sandbox">sandbox</option>
                <option value="production">production</option>
              </select>
            </label>
            {!editingId && (
              <>
                <label className="text-xs text-muted-foreground">Credential type
                  <select value={form.credentialType} onChange={(e) => setForm({ ...form, credentialType: e.target.value })} className={input}>
                    {CREDENTIAL_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </label>
                <label className="text-xs text-muted-foreground">Credential reference (secret-manager pointer only, e.g. env:INSURER_API_KEY)
                  <input value={form.credentialReference} onChange={(e) => setForm({ ...form, credentialReference: e.target.value })} className={input} placeholder="env:INSURER_API_KEY" />
                </label>
              </>
            )}
          </div>
          <p className="mt-2 text-xs font-semibold uppercase text-muted-foreground">Capabilities</p>
          <div className="mt-1 flex flex-wrap gap-3">
            {(Object.keys(CAP_LABELS) as (keyof IntegrationForm['capabilities'])[]).map((k) => (
              <label key={k} className="flex items-center gap-1.5 text-xs">
                <input type="checkbox" checked={form.capabilities[k]} onChange={(e) => setForm({ ...form, capabilities: { ...form.capabilities, [k]: e.target.checked } })} />
                {CAP_LABELS[k]}
              </label>
            ))}
          </div>
          <label className="mt-3 block text-xs text-muted-foreground">Configuration (JSON, non-secret only)
            <textarea value={configText} onChange={(e) => setConfigText(e.target.value)} rows={3} className={`${input} font-mono`} />
          </label>
          <button className={`mt-3 ${button}`} disabled={busy || !form.adapterKey} onClick={submit}>
            {busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : editingId ? 'Save changes' : 'Create integration'}
          </button>
          {editingId && (
            <p className="mt-2 text-xs text-muted-foreground">
              Credentials are not editable here — use Rotate credential on the integration row.
            </p>
          )}
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-card-border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-card-border text-left text-xs text-muted-foreground">
              <th className="px-3 py-2">Insurer</th>
              <th className="px-3 py-2">Adapter</th>
              <th className="px-3 py-2">Type</th>
              <th className="px-3 py-2">Env</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Capabilities</th>
              <th className="px-3 py-2">Credential</th>
              <th className="px-3 py-2">Claims / events</th>
              <th className="px-3 py-2">Updated</th>
              <th className="px-3 py-2"></th>
            </tr>
          </thead>
          <tbody>
            {integrations.map((i: any) => {
              const caps = (i.capabilities ?? {}) as Record<string, boolean>;
              const enabled = Object.entries(CAP_LABELS).filter(([k]) => caps[k as keyof typeof caps]).map(([, l]) => l);
              const cred = (i.credentials ?? [])[0];
              return (
                <tr key={i.id} className="border-b border-card-border/50 align-top">
                  <td className="px-3 py-2">{i.insurerDirectory?.displayName ?? i.insurerDirectory?.legalName ?? '—'}</td>
                  <td className="px-3 py-2 font-mono text-xs">{i.adapterKey}</td>
                  <td className="px-3 py-2">{i.integrationType}</td>
                  <td className="px-3 py-2">{i.environment}</td>
                  <td className="px-3 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] ${i.status === 'active' ? 'bg-green-100 text-green-800' : i.status === 'disabled' || i.status === 'error' ? 'bg-red-100 text-red-800' : 'bg-muted'}`}>{i.status}</span>
                  </td>
                  <td className="px-3 py-2 text-xs">{enabled.length ? enabled.join(', ') : '—'}</td>
                  <td className="px-3 py-2 text-xs">
                    {cred ? <>{cred.credentialType} · {cred.status}</> : '—'}
                  </td>
                  <td className="px-3 py-2 text-xs">{i._count?.externalClaims ?? 0} / {i._count?.events ?? 0}</td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">{new Date(i.updatedAt).toLocaleString()}</td>
                  <td className="px-3 py-2">
                    <div className="flex gap-2">
                      <button className="text-xs underline" disabled={busy} onClick={() => startEdit(i)}>Edit</button>
                      {i.status !== 'active' && i.status !== 'disabled' && (
                        <button className="text-xs underline" disabled={busy} onClick={() => setStatus(i.id, 'active')}>Activate</button>
                      )}
                      {i.status === 'active' && (
                        <button className="text-xs underline" disabled={busy} onClick={() => setStatus(i.id, 'disabled')}>Disable</button>
                      )}
                      <button className="text-xs underline" disabled={busy} onClick={() => setRotateId(rotateId === i.id ? null : i.id)}>Rotate credential</button>
                    </div>
                    {rotateId === i.id && (
                      <div className="mt-2 w-64 space-y-2 rounded-lg border border-card-border p-2">
                        <p className="text-[11px] text-muted-foreground">
                          Rotate the secret in the external secret manager/provider first — this only updates the reference ClaimMate uses. The old reference is never shown.
                        </p>
                        <select value={rotateType} onChange={(e) => setRotateType(e.target.value)} className={input}>
                          {CREDENTIAL_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                        </select>
                        <input value={rotateRef} onChange={(e) => setRotateRef(e.target.value)} className={input} placeholder="env:NEW_INSURER_API_KEY or sm://path" />
                        <div className="flex gap-2">
                          <button className="text-xs underline" disabled={busy} onClick={() => rotateCredential(i.id)}>Confirm rotation</button>
                          <button className="text-xs text-muted-foreground underline" onClick={() => setRotateId(null)}>Cancel</button>
                        </div>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
            {!integrations.length && (
              <tr><td colSpan={10} className="px-3 py-6 text-center text-xs text-muted-foreground">No integrations configured.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">
        Credential references are secret-manager pointers only (env:NAME or sm://path) and are never displayed here.
      </p>
    </div>
  );
}
