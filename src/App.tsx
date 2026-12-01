import React, { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { AppShell, type OwnerSection, type RetailerSection } from './components/AppShell.tsx';
import { LandingPage } from './pages/LandingPage.tsx';
import { AuthPages } from './pages/AuthPages.tsx';
import { PublicCardPage } from './pages/PublicCardPage.tsx';
import { NotFoundPage } from './pages/NotFoundPage.tsx';
import {
  DEFAULT_PLATFORM_SETTINGS,
  fetchOwnerSnapshot,
  fetchRetailerSnapshot,
} from './lib/platformService.ts';

// Console pages are split out of the public bundle: a customer scanning a card
// must never download the owner/retailer workspace code.
const OwnerDashboardPage = lazy(() =>
  import('./pages/owner/OwnerDashboardPage.tsx').then((m) => ({ default: m.OwnerDashboardPage }))
);
const OwnerRetailersPage = lazy(() =>
  import('./pages/owner/OwnerRetailersPage.tsx').then((m) => ({ default: m.OwnerRetailersPage }))
);
const OwnerInventoryPage = lazy(() =>
  import('./pages/owner/OwnerInventoryPage.tsx').then((m) => ({ default: m.OwnerInventoryPage }))
);
const OwnerCommonQrBatchesPage = lazy(() =>
  import('./pages/owner/OwnerCommonQrBatchesPage.tsx').then((m) => ({ default: m.OwnerCommonQrBatchesPage }))
);
const OwnerApprovalsPage = lazy(() =>
  import('./pages/owner/OwnerApprovalsPage.tsx').then((m) => ({ default: m.OwnerApprovalsPage }))
);
const OwnerFinanceAndAuditPage = lazy(() =>
  import('./pages/owner/OwnerFinanceAndAuditPage.tsx').then((m) => ({ default: m.OwnerFinanceAndAuditPage }))
);
const OwnerAiReviewPage = lazy(() =>
  import('./pages/owner/OwnerAiReviewPage.tsx').then((m) => ({ default: m.OwnerAiReviewPage }))
);
const RetailerDashboardPage = lazy(() =>
  import('./pages/retailer/RetailerDashboardPage.tsx').then((m) => ({ default: m.RetailerDashboardPage }))
);
const RetailerScanPage = lazy(() =>
  import('./pages/retailer/RetailerScanPage.tsx').then((m) => ({ default: m.RetailerScanPage }))
);
const RetailerCommonQrPage = lazy(() =>
  import('./pages/retailer/RetailerCommonQrPage.tsx').then((m) => ({ default: m.RetailerCommonQrPage }))
);
const RetailerCardsAndEarningsPage = lazy(() =>
  import('./pages/retailer/RetailerCardsAndEarningsPage.tsx').then((m) => ({
    default: m.RetailerCardsAndEarningsPage,
  }))
);
const RetailerAiReviewPage = lazy(() =>
  import('./pages/retailer/RetailerAiReviewPage.tsx').then((m) => ({ default: m.RetailerAiReviewPage }))
);

function SectionFallback() {
  return (
    <div className="flex justify-center py-20">
      <div className="h-7 w-7 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
    </div>
  );
}

function OwnerWorkspace({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { account, config } = useAuth();
  const [section, setSection] = useState<OwnerSection>('overview');
  const [visitedSections, setVisitedSections] = useState<Set<OwnerSection>>(() => new Set(['overview']));
  const [globalSearch, setGlobalSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof fetchOwnerSnapshot>> | null>(null);

  const selectSection = useCallback((next: OwnerSection) => {
    setSection(next);
    setVisitedSections((prev) => {
      if (prev.has(next)) return prev;
      const copy = new Set(prev);
      copy.add(next);
      return copy;
    });
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchOwnerSnapshot();
      setSnapshot(data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  if (!account) return null;

  const baseUrl = snapshot?.settings.canonicalDomain || config.publicBaseUrl || window.location.origin;
  const pendingCount =
    (snapshot?.linkRequests.filter((r) => r.status === 'pending').length || 0) +
    (snapshot?.transferRequests.filter((t) => t.status === 'pending').length || 0) +
    (snapshot?.users.filter((u) => u.role === 'pending').length || 0);

  return (
    <AppShell
      mode="owner"
      activeSection={section}
      onSelectSection={(sec) => selectSection(sec as OwnerSection)}
      globalSearch={globalSearch}
      onGlobalSearchChange={(q) => {
        setGlobalSearch(q);
        if (q.trim() && section !== 'overview') {
          selectSection('overview');
        }
      }}
      pendingCount={pendingCount}
    >
      {loading && !snapshot ? (
        <SectionFallback />
      ) : snapshot ? (
        <Suspense fallback={<SectionFallback />}>
        <>
          {visitedSections.has('overview') && (
            <div className={section === 'overview' ? '' : 'hidden'}>
              <OwnerDashboardPage
                globalSearch={globalSearch}
                retailers={snapshot.retailers}
                cards={snapshot.cards}
                customers={snapshot.customers}
                activations={snapshot.activations}
                linkRequests={snapshot.linkRequests}
                transferRequests={snapshot.transferRequests}
                scanEvents={snapshot.scanEvents}
                onNavigateSection={(sec) => selectSection(sec as OwnerSection)}
              />
            </div>
          )}
          {visitedSections.has('retailers') && (
            <div className={section === 'retailers' ? '' : 'hidden'}>
              <OwnerRetailersPage
                ownerUid={account.uid}
                baseUrl={baseUrl}
                users={snapshot.users}
                retailers={snapshot.retailers}
                invitations={snapshot.invitations}
                cards={snapshot.cards}
                onRefresh={loadData}
              />
            </div>
          )}
          {visitedSections.has('inventory') && (
            <div className={section === 'inventory' ? '' : 'hidden'}>
              <OwnerInventoryPage
                ownerUid={account.uid}
                baseUrl={baseUrl}
                nfcInstructions={snapshot.settings.nfcInstructions}
                cards={snapshot.cards}
                retailers={snapshot.retailers}
                assignments={snapshot.assignments}
                activations={snapshot.activations}
                onRefresh={loadData}
              />
            </div>
          )}
          {visitedSections.has('common_qr_batches') && (
            <div className={section === 'common_qr_batches' ? '' : 'hidden'}>
              <OwnerCommonQrBatchesPage
                ownerUid={account.uid}
                batches={snapshot.commonQrBatches}
                auditLogs={snapshot.auditLogs}
                activations={snapshot.activations}
                onRefresh={loadData}
              />
            </div>
          )}
          {visitedSections.has('approvals') && (
            <div className={section === 'approvals' ? '' : 'hidden'}>
              <OwnerApprovalsPage
                ownerUid={account.uid}
                linkRequests={snapshot.linkRequests}
                transferRequests={snapshot.transferRequests}
                retailers={snapshot.retailers}
                cards={snapshot.cards}
                onRefresh={loadData}
              />
            </div>
          )}
          {visitedSections.has('ai_reviews') && (
            <div className={section === 'ai_reviews' ? '' : 'hidden'}>
              <OwnerAiReviewPage
                ownerUid={account.uid}
                onRefreshParent={loadData}
              />
            </div>
          )}
          {visitedSections.has('analytics') && (
            <div className={section === 'analytics' ? '' : 'hidden'}>
              <OwnerFinanceAndAuditPage
                section="analytics"
                ownerUid={account.uid}
                scanEvents={snapshot.scanEvents}
                auditLogs={snapshot.auditLogs}
                settings={snapshot.settings}
                onRefresh={loadData}
              />
            </div>
          )}
          {visitedSections.has('settings') && (
            <div className={section === 'settings' ? '' : 'hidden'}>
              <OwnerFinanceAndAuditPage
                section="settings"
                ownerUid={account.uid}
                scanEvents={snapshot.scanEvents}
                auditLogs={snapshot.auditLogs}
                settings={snapshot.settings}
                onRefresh={loadData}
              />
            </div>
          )}
        </>
        </Suspense>
      ) : (
        <div className="py-12 text-center text-sm text-slate-600">
          Unable to load Owner console.{' '}
          <button type="button" onClick={() => onNavigate('/')} className="text-indigo-600 underline">
            Go Home
          </button>
        </div>
      )}
    </AppShell>
  );
}

function RetailerWorkspace({ initialSection = 'overview' }: { initialSection?: RetailerSection }) {
  const { account, retailer, config } = useAuth();
  const [section, setSection] = useState<RetailerSection>(initialSection);
  const [visitedSections, setVisitedSections] = useState<Set<RetailerSection>>(
    () => new Set([initialSection])
  );
  const [loading, setLoading] = useState(true);
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof fetchRetailerSnapshot>> | null>(null);

  const selectSection = useCallback((next: RetailerSection) => {
    setSection(next);
    setVisitedSections((prev) => {
      if (prev.has(next)) return prev;
      const copy = new Set(prev);
      copy.add(next);
      return copy;
    });
  }, []);

  const loadData = useCallback(async () => {
    if (!account?.uid || !account?.retailerId) return;
    setLoading(true);
    try {
      const data = await fetchRetailerSnapshot(account.uid, account.retailerId);
      setSnapshot(data);
    } catch (err) {
      console.error('Retailer workspace data could not be loaded:', err);
    } finally {
      setLoading(false);
    }
  }, [account?.retailerId, account?.uid]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  if (!account || !retailer) return null;

  const settings = snapshot?.settings || DEFAULT_PLATFORM_SETTINGS;
  const baseUrl = settings.canonicalDomain || config.publicBaseUrl || window.location.origin;

  return (
    <AppShell
      mode="retailer"
      activeSection={section}
      onSelectSection={(sec) => selectSection(sec as RetailerSection)}
    >
      {loading && !snapshot ? (
        <SectionFallback />
      ) : snapshot ? (
        <Suspense fallback={<SectionFallback />}>
        <>
          {visitedSections.has('overview') && (
            <div className={section === 'overview' ? '' : 'hidden'}>
              <RetailerDashboardPage
                section="overview"
                retailer={snapshot.retailer || retailer}
                cards={snapshot.cards}
                activations={snapshot.activations}
                linkRequests={snapshot.linkRequests}
                onNavigateSection={(sec) => selectSection(sec as RetailerSection)}
              />
            </div>
          )}
          {visitedSections.has('profile') && (
            <div className={section === 'profile' ? '' : 'hidden'}>
              <RetailerDashboardPage
                section="profile"
                retailer={snapshot.retailer || retailer}
                cards={snapshot.cards}
                activations={snapshot.activations}
                linkRequests={snapshot.linkRequests}
                onNavigateSection={(sec) => selectSection(sec as RetailerSection)}
              />
            </div>
          )}
          {visitedSections.has('scan') && (
            <div className={section === 'scan' ? '' : 'hidden'}>
              <RetailerScanPage
                retailer={snapshot.retailer || retailer}
                retailerUid={account.uid}
                baseUrl={baseUrl}
                requireCustomerEmail={settings.requireCustomerEmail}
                onActivationComplete={loadData}
                onNavigateSection={(sec) => selectSection(sec as RetailerSection)}
              />
            </div>
          )}
          {visitedSections.has('commonqr') && (
            <div className={section === 'commonqr' ? '' : 'hidden'}>
              <RetailerCommonQrPage
                retailer={snapshot.retailer || retailer}
                retailerUid={account.uid}
                baseUrl={baseUrl}
                requireCustomerEmail={settings.requireCustomerEmail}
                onActivationComplete={loadData}
                onNavigateSection={(sec) => selectSection(sec as RetailerSection)}
              />
            </div>
          )}
          {visitedSections.has('assigned') && (
            <div className={section === 'assigned' ? '' : 'hidden'}>
              <RetailerCardsAndEarningsPage
                section="assigned"
                retailer={snapshot.retailer || retailer}
                retailerUid={account.uid}
                baseUrl={baseUrl}
                nfcInstructions={settings.nfcInstructions}
                allowTransferRequests={settings.allowRetailerTransferRequests}
                cards={snapshot.cards}
                linkRequests={snapshot.linkRequests}
                transferRequests={snapshot.transferRequests}
                onRefresh={loadData}
                onNavigateSection={(sec) => selectSection(sec as RetailerSection)}
              />
            </div>
          )}
          {visitedSections.has('activated') && (
            <div className={section === 'activated' ? '' : 'hidden'}>
              <RetailerCardsAndEarningsPage
                section="activated"
                retailer={snapshot.retailer || retailer}
                retailerUid={account.uid}
                baseUrl={baseUrl}
                nfcInstructions={settings.nfcInstructions}
                allowTransferRequests={settings.allowRetailerTransferRequests}
                cards={snapshot.cards}
                linkRequests={snapshot.linkRequests}
                transferRequests={snapshot.transferRequests}
                onRefresh={loadData}
                onNavigateSection={(sec) => selectSection(sec as RetailerSection)}
              />
            </div>
          )}
          {visitedSections.has('reviews') && (
            <div className={section === 'reviews' ? '' : 'hidden'}>
              <RetailerAiReviewPage
                retailerId={account.retailerId || retailer.id}
                retailerUid={account.uid}
                onRefreshParent={loadData}
              />
            </div>
          )}
          {visitedSections.has('requests') && (
            <div className={section === 'requests' ? '' : 'hidden'}>
              <RetailerCardsAndEarningsPage
                section="requests"
                retailer={snapshot.retailer || retailer}
                retailerUid={account.uid}
                baseUrl={baseUrl}
                nfcInstructions={settings.nfcInstructions}
                allowTransferRequests={settings.allowRetailerTransferRequests}
                cards={snapshot.cards}
                linkRequests={snapshot.linkRequests}
                transferRequests={snapshot.transferRequests}
                onRefresh={loadData}
                onNavigateSection={(sec) => selectSection(sec as RetailerSection)}
              />
            </div>
          )}
        </>
        </Suspense>
      ) : null}
    </AppShell>
  );
}

function AppRouter() {
  const { loading, firebaseUser, role } = useAuth();
  const [locationState, setLocationState] = useState<{ pathname: string; search: string }>(() => ({
    pathname: window.location.pathname,
    search: window.location.search,
  }));

  useEffect(() => {
    const onPop = () =>
      setLocationState({
        pathname: window.location.pathname,
        search: window.location.search,
      });
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((nextPath: string) => {
    const parsed = new URL(nextPath, window.location.origin);
    if (window.location.pathname !== parsed.pathname || window.location.search !== parsed.search) {
      window.history.pushState({}, '', `${parsed.pathname}${parsed.search}`);
      setLocationState({ pathname: parsed.pathname, search: parsed.search });
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, []);

  const { pathname, search } = locationState;
  const portalToken = new URLSearchParams(search).get('portal')?.trim() || undefined;

  // Public card route /c/:slug NEVER waits on or requires authentication
  const cardMatch = pathname.match(/^\/c\/([a-zA-Z0-9_-]{8,64})\/?$/);
  if (cardMatch) {
    return <PublicCardPage slug={cardMatch[1]} />;
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--color-canvas)]">
        <div className="h-7 w-7 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
      </div>
    );
  }

  const inviteMatch = pathname.match(/^\/invite\/([a-zA-Z0-9_-]{8,128})\/?$/);
  if (inviteMatch) {
    if (role === 'retailer') {
      return <RetailerWorkspace initialSection="overview" />;
    }
    return <AuthPages mode="invite" inviteId={inviteMatch[1]} onNavigate={navigate} />;
  }

  if (pathname === '/setup-owner') {
    if (role === 'owner') {
      return <OwnerWorkspace onNavigate={navigate} />;
    }
    return <AuthPages mode="setup-owner" onNavigate={navigate} />;
  }

  // Keep /login exact; Retailer Portal opens strictly with valid ?portal=<token>
  if (pathname === '/login' || pathname === '/register') {
    if (role === 'owner') {
      return <OwnerWorkspace onNavigate={navigate} />;
    }
    if (role === 'retailer') {
      return <RetailerWorkspace initialSection="overview" />;
    }
    return <AuthPages mode="login" portalToken={portalToken} onNavigate={navigate} />;
  }

  if (pathname.startsWith('/owner')) {
    if (!firebaseUser || !role) {
      return <AuthPages mode="login" onNavigate={navigate} />;
    }
    if (role === 'owner') {
      return <OwnerWorkspace onNavigate={navigate} />;
    }
    // Retailers, pending, suspended users NEVER see Owner console
    if (role === 'retailer') {
      return <RetailerWorkspace initialSection="overview" />;
    }
    return <AuthPages mode="login" onNavigate={navigate} />;
  }

  if (pathname.startsWith('/retailer') || pathname === '/scan') {
    if (role === 'retailer') {
      return <RetailerWorkspace initialSection={pathname === '/scan' ? 'scan' : 'overview'} />;
    }
    if (role === 'owner') {
      return <OwnerWorkspace onNavigate={navigate} />;
    }
    return <AuthPages mode="retailer-restricted" onNavigate={navigate} />;
  }

  if (pathname === '/' || pathname === '') {
    return <LandingPage onNavigate={navigate} />;
  }

  return <NotFoundPage onNavigate={navigate} />;
}

export default function App() {
  // Public QR/NFC entry: mount the customer page without the authentication
  // provider (and therefore without Firebase/Supabase SDKs) so a scan is fast.
  const publicCardEntry = window.location.pathname.match(/^\/c\/([a-zA-Z0-9_-]{8,64})\/?$/);
  if (publicCardEntry) {
    return (
      <ErrorBoundary>
        <PublicCardPage slug={publicCardEntry[1]} />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <AuthProvider>
        <AppRouter />
      </AuthProvider>
    </ErrorBoundary>
  );
}
