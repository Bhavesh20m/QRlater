import React, { useState } from 'react';
import {
  Activity,
  CheckSquare,
  CreditCard,
  LayoutDashboard,
  LogOut,
  Menu,
  Nfc,
  QrCode,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { Input } from './ui/input.tsx';

export type OwnerSection =
  | 'overview'
  | 'retailers'
  | 'inventory'
  | 'common_qr_batches'
  | 'approvals'
  | 'ai_reviews'
  | 'analytics'
  | 'settings';

export type RetailerSection =
  | 'overview'
  | 'scan'
  | 'commonqr'
  | 'assigned'
  | 'activated'
  | 'reviews'
  | 'requests'
  | 'profile';

interface AppShellProps {
  mode: 'owner' | 'retailer';
  activeSection: string;
  onSelectSection: (section: string) => void;
  globalSearch?: string;
  onGlobalSearchChange?: (q: string) => void;
  pendingCount?: number;
  children: React.ReactNode;
}

interface NavItem {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  badge?: number;
  primary?: boolean;
}

const OWNER_HEADINGS: Record<string, { title: string; subtitle: string }> = {
  overview: { title: 'Owner Dashboard', subtitle: 'Platform health, activity, and pending decisions' },
  retailers: { title: 'Owners & Retailers', subtitle: 'Provision accounts, invitations, and access' },
  inventory: { title: 'Card Inventory', subtitle: 'Serialized NFC and QR card lifecycle' },
  common_qr_batches: { title: 'Common QR Batches', subtitle: 'Shared destination batches and progress' },
  approvals: { title: 'Approvals Queue', subtitle: 'Destination changes and transfer requests' },
  ai_reviews: { title: 'AI Reviews', subtitle: 'Review experience configuration and analytics' },
  analytics: { title: 'Analytics & Audit Logs', subtitle: 'Scan telemetry and immutable audit trail' },
  settings: { title: 'Platform Settings', subtitle: 'Branding, domains, and platform defaults' },
};

const RETAILER_HEADINGS: Record<string, { title: string; subtitle: string }> = {
  overview: { title: 'Retailer Overview', subtitle: 'Your cards, activity, and quick actions' },
  scan: { title: 'Scan All-in-One', subtitle: 'Activate any assigned card in one scan' },
  commonqr: { title: 'Configure Cards', subtitle: 'Set destinations sequentially for your batch' },
  assigned: { title: 'Assigned Cards', subtitle: 'Cards allocated to your business' },
  activated: { title: 'Activated Cards', subtitle: 'Live destinations and permanent links' },
  reviews: { title: 'AI Reviews', subtitle: 'Review performance for your business' },
  requests: { title: 'Link Change Requests', subtitle: 'Submitted destination changes' },
  profile: { title: 'Profile', subtitle: 'Business details and account security' },
};

export function AppShell({
  mode,
  activeSection,
  onSelectSection,
  globalSearch,
  onGlobalSearchChange,
  pendingCount = 0,
  children,
}: AppShellProps) {
  const { account, logout } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);

  const ownerNav: NavItem[] = [
    { id: 'overview', label: 'Owner Dashboard', icon: LayoutDashboard },
    { id: 'retailers', label: 'Owners & Retailers', icon: Users },
    { id: 'inventory', label: 'Card Inventory', icon: CreditCard },
    { id: 'common_qr_batches', label: 'Common QR Batches', icon: QrCode },
    { id: 'approvals', label: 'Approvals Queue', icon: CheckSquare, badge: pendingCount > 0 ? pendingCount : undefined },
    { id: 'ai_reviews', label: 'AI Reviews', icon: Sparkles },
    { id: 'analytics', label: 'Analytics & Audit', icon: Activity },
    { id: 'settings', label: 'Platform Settings', icon: Settings },
  ];

  const retailerNav: NavItem[] = [
    { id: 'commonqr', label: 'Configure Cards', icon: QrCode, primary: true },
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'scan', label: 'Scan All-in-One', icon: Nfc },
    { id: 'assigned', label: 'Assigned Cards', icon: QrCode },
    { id: 'activated', label: 'Activated Cards', icon: Nfc },
    { id: 'reviews', label: 'AI Reviews', icon: Sparkles },
    { id: 'requests', label: 'Link Change Requests', icon: CheckSquare },
    { id: 'profile', label: 'Profile', icon: UserCheck },
  ];

  const navItems = mode === 'owner' ? ownerNav : retailerNav;
  const headings = mode === 'owner' ? OWNER_HEADINGS : RETAILER_HEADINGS;
  const heading = headings[activeSection] || headings.overview;
  const initial = (account?.displayName || account?.email || 'Q').trim().slice(0, 1).toUpperCase();

  const sidebar = (
    <div className="flex h-full flex-col bg-white">
      <div className="flex h-[68px] shrink-0 items-center gap-3 border-b border-slate-200/70 px-5">
        <div className="flex h-9 w-9 items-center justify-center rounded-[11px] bg-gradient-to-b from-indigo-500 to-indigo-700 text-white shadow-[0_2px_8px_-2px_rgba(74,83,214,0.6),inset_0_1px_0_rgba(255,255,255,0.25)]">
          <Nfc className="h-[18px] w-[18px]" strokeWidth={2.2} />
        </div>
        <div className="min-w-0">
          <div className="truncate font-display text-[14px] font-[650] tracking-[-0.02em] text-slate-900">
            QR Later
          </div>
          <div className="truncate text-[11px] font-[500] tracking-[0.01em] text-slate-500">
            {mode === 'owner' ? 'Owner Console' : 'Retailer Portal'}
          </div>
        </div>
      </div>

      <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 py-4" aria-label="Primary">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;

          if (item.primary && mode === 'retailer') {
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelectSection(item.id);
                  setMobileOpen(false);
                }}
                className="press mb-3 flex w-full items-center gap-2.5 rounded-xl bg-indigo-600 px-3 py-2.5 text-[13.5px] font-[600] text-white shadow-[0_1px_2px_rgba(16,24,40,0.14),0_8px_20px_-14px_rgba(74,83,214,0.9)] transition-colors hover:bg-indigo-700 active:bg-indigo-800"
              >
                <Icon className="h-4 w-4 shrink-0" strokeWidth={2.2} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          }

          return (
            <button
              key={item.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => {
                onSelectSection(item.id);
                setMobileOpen(false);
              }}
              className={`press group flex w-full items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-[13.5px] font-[500] tracking-[-0.004em] ${
                active
                  ? 'bg-indigo-50 text-indigo-800 shadow-[inset_0_0_0_1px_rgba(74,83,214,0.12)]'
                  : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900'
              }`}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <Icon
                  className={`h-[17px] w-[17px] shrink-0 transition-colors duration-200 ${
                    active ? 'text-indigo-600' : 'text-slate-400 group-hover:text-slate-600'
                  }`}
                  strokeWidth={active ? 2.2 : 1.9}
                />
                <span className="truncate">{item.label}</span>
              </span>
              {item.badge !== undefined && (
                <span className="rounded-full bg-amber-100 px-1.5 py-[1px] text-[11px] font-[600] tabular-nums text-amber-800">
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="shrink-0 border-t border-slate-200/70 p-3">
        <div className="flex items-center gap-2.5 rounded-xl px-2 py-2">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[12px] font-[600] text-slate-700">
            {initial}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1 truncate text-[12.5px] font-[600] text-slate-900">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-indigo-600" strokeWidth={2.2} />
              <span className="truncate">{account?.displayName}</span>
            </div>
            <div className="truncate text-[11px] text-slate-500">{account?.email}</div>
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            aria-label="Sign out"
            title="Sign out"
            className="press rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-[var(--color-canvas)]">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[248px] flex-col border-r border-slate-200/80 lg:flex">
        {sidebar}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="animate-fade fixed inset-0 bg-slate-950/35 backdrop-blur-[2px]"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="animate-step-in relative z-10 flex h-full w-[280px] max-w-[86vw] flex-col shadow-[0_24px_70px_-30px_rgba(16,24,40,0.5)]">
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              className="absolute right-3 top-4 z-20 rounded-full p-1.5 text-slate-500 transition-colors hover:bg-slate-100"
              aria-label="Close menu"
            >
              <X className="h-5 w-5" />
            </button>
            {sidebar}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col lg:pl-[248px]">
        <header className="sticky top-0 z-20 border-b border-slate-200/70 bg-white/80 backdrop-blur-xl">
          <div className="mx-auto flex h-[68px] w-full max-w-[1200px] items-center gap-3 px-4 sm:px-7">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="press -ml-1 rounded-lg p-2 text-slate-600 transition-colors hover:bg-slate-100 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>

            <div className="min-w-0 flex-1">
              <h1 className="truncate font-display text-[15px] font-[620] tracking-[-0.02em] text-slate-900">
                {heading.title}
              </h1>
              <p className="hidden truncate text-[11.5px] text-slate-500 sm:block">{heading.subtitle}</p>
            </div>

            {mode === 'owner' && onGlobalSearchChange && (
              <div className="relative w-full max-w-[300px] shrink-0">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-[15px] w-[15px] -translate-y-1/2 text-slate-400" />
                <Input
                  value={globalSearch || ''}
                  onChange={(e) => onGlobalSearchChange(e.target.value)}
                  placeholder="Search cards, retailers, customers"
                  aria-label="Global search"
                  className="h-9 rounded-[10px] bg-slate-50/80 pl-9 text-[13px] hover:bg-white focus:bg-white"
                />
              </div>
            )}
          </div>
        </header>

        <main key={activeSection} className="animate-fade mx-auto w-full max-w-[1200px] flex-1 px-4 py-6 sm:px-7 sm:py-8">
          {children}
        </main>
      </div>
    </div>
  );
}
