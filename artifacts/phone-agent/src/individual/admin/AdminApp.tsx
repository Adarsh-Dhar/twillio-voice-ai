import { useEffect, useState } from 'react';
import { Redirect, Route, Switch } from 'wouter';
import { LoaderCircle } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { InsurersAdminPage } from './InsurersAdminPage';
import { ReadinessTemplatesAdminPage } from './ReadinessTemplatesAdminPage';
import { WorkflowsAdminPage } from './WorkflowsAdminPage';
import { IntegrationMonitoringAdminPage } from './IntegrationMonitoringAdminPage';
import { IntegrationsAdminPage } from './IntegrationsAdminPage';
import { BenchmarkManagementAdminPage } from './BenchmarkManagementAdminPage';

const NAV = [
  { path: '/admin', label: 'Overview' },
  { path: '/admin/insurers', label: 'Insurers' },
  { path: '/admin/readiness-templates', label: 'Readiness templates' },
  { path: '/admin/workflows', label: 'Workflows' },
  { path: '/admin/integration-monitoring', label: 'Integration monitoring' },
  { path: '/admin/integrations', label: 'Integrations' },
  { path: '/admin/benchmarks', label: 'Benchmarks' },
];

export function AdminApp() {
  const [allowed, setAllowed] = useState<boolean | null>(null);

  useEffect(() => {
    apiFetch(`${API_BASE_URL}/admin/integration-monitoring`)
      .then((r) => setAllowed(r.ok))
      .catch(() => setAllowed(false));
  }, []);

  if (allowed === null) {
    return <div className="flex min-h-dvh items-center justify-center"><LoaderCircle className="h-6 w-6 animate-spin" /></div>;
  }
  if (!allowed) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-2 p-6 text-center">
        <h1 className="text-lg font-bold">Platform administration</h1>
        <p className="max-w-sm text-sm text-muted-foreground">
          This area is restricted to platform administrators. If you believe you should have access,
          ask the deployment owner to add your account ID to PLATFORM_ADMIN_ACCOUNT_IDS.
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh">
      <aside className="w-52 shrink-0 border-r border-card-border p-3">
        <p className="mb-3 px-2 text-xs font-semibold uppercase text-muted-foreground">Admin</p>
        <nav className="space-y-0.5">
          {NAV.map((n) => (
            <a key={n.path} href={n.path} className="block rounded-lg px-2 py-1.5 text-sm hover:bg-muted">{n.label}</a>
          ))}
        </nav>
      </aside>
      <main className="min-w-0 flex-1 p-6">
        <Switch>
          <Route path="/admin" component={AdminOverview} />
          <Route path="/admin/insurers" component={InsurersAdminPage} />
          <Route path="/admin/readiness-templates" component={ReadinessTemplatesAdminPage} />
          <Route path="/admin/workflows" component={WorkflowsAdminPage} />
          <Route path="/admin/integration-monitoring" component={IntegrationMonitoringAdminPage} />
          <Route path="/admin/integrations" component={IntegrationsAdminPage} />
          <Route path="/admin/benchmarks" component={BenchmarkManagementAdminPage} />
          <Route><Redirect to="/admin" /></Route>
        </Switch>
      </main>
    </div>
  );
}

function AdminOverview() {
  return (
    <div>
      <h1 className="text-xl font-bold">Platform administration</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Govern insurer integrations, readiness templates, workflow definitions and monitor integration health.
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {NAV.slice(1).map((n) => (
          <a key={n.path} href={n.path} className="rounded-xl border border-card-border p-4 text-sm font-medium hover:bg-muted">{n.label} →</a>
        ))}
      </div>
    </div>
  );
}
