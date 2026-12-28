import { lazy, Suspense } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Redirect, Route, Router as WouterRouter, Switch } from 'wouter';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import { LoginPage } from '@/pages/LoginPage';
import { SignupPage } from '@/pages/SignupPage';
import { AuthProvider } from '@/context/AuthContext';
import { useAuth } from '@/hooks/useAuth';
import { SharePage } from '@/individual/pages/SharePage';

const IndividualApp = lazy(() => import('@/individual/IndividualApp'));

const queryClient = new QueryClient();

function Spinner() {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-background">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-muted border-t-foreground" />
    </div>
  );
}

/**
 * The backend redirects to "/" after OAuth.
 * Signed-in users go straight to their claims; everyone else to /login.
 */
function RootRedirect() {
  const { isSigned, loading } = useAuth();
  const search = window.location.search;

  if (loading) {
    return <Spinner />;
  }

  if (!isSigned) return <Redirect to={`/login${search}`} />;

  return <Redirect to="/claims" />;
}

function SignedInApp() {
  const { isSigned, loading } = useAuth();

  if (loading) {
    return <Spinner />;
  }

  if (!isSigned) {
    return <Redirect to="/login" />;
  }

  return (
    <Suspense fallback={<Spinner />}>
      <IndividualApp />
    </Suspense>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ErrorBoundary>
        <TooltipProvider>
          <AuthProvider>
            <WouterRouter>
              <Switch>
                <Route path="/login"    component={LoginPage} />
                <Route path="/signup"   component={SignupPage} />
                <Route path="/"         component={RootRedirect} />
                <Route path="/share/:token" component={SharePage} />
                <Route component={SignedInApp} />
              </Switch>
            </WouterRouter>
            <Toaster />
          </AuthProvider>
        </TooltipProvider>
      </ErrorBoundary>
    </QueryClientProvider>
  );
}
