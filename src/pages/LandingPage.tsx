import React from 'react';
import {
  ArrowRight,
  CheckCircle2,
  CreditCard,
  Lock,
  Nfc,
  QrCode,
  ScanLine,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { Button } from '../components/ui/button.tsx';
import { useAuth } from '../context/AuthContext.tsx';

interface LandingPageProps {
  onNavigate: (path: string) => void;
}

export function LandingPage({ onNavigate }: LandingPageProps) {
  const { role } = useAuth();

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Clean Top Bar Contract */}
      <header className="sticky top-0 z-30 h-16 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="flex items-center gap-2.5 text-left shrink-0"
          >
            <div className="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0">
              <Nfc className="h-4 w-4" />
            </div>
            <span className="font-display font-bold text-base tracking-tight text-slate-900 whitespace-nowrap">
              QRLater Enterprise
            </span>
          </button>

          <div className="flex items-center gap-2.5 shrink-0">
            {role === 'owner' ? (
              <Button size="sm" className="bg-indigo-600 hover:bg-indigo-700 text-white" onClick={() => onNavigate('/owner')}>
                Open Owner Console
                <ArrowRight className="h-4 w-4 ml-1.5" />
              </Button>
            ) : role === 'retailer' ? (
              <Button size="sm" className="bg-indigo-600 hover:bg-indigo-700 text-white" onClick={() => onNavigate('/retailer')}>
                Open Retailer Workspace
                <ArrowRight className="h-4 w-4 ml-1.5" />
              </Button>
            ) : (
              <Button
                size="sm"
                className="bg-indigo-600 hover:bg-indigo-700 text-white whitespace-nowrap"
                onClick={() => onNavigate('/login')}
              >
                Owner Sign In
                <ArrowRight className="h-4 w-4 ml-1.5" />
              </Button>
            )}
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 pt-12 pb-16 lg:pt-16 lg:pb-20">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          <div className="lg:col-span-7 space-y-6">
            <div className="text-xs font-semibold uppercase tracking-widest text-indigo-700">
              NFC + Dynamic QR Card Infrastructure
            </div>
            <h1 className="font-display text-3xl sm:text-5xl font-bold tracking-tight text-slate-950 leading-[1.1] text-balance">
              Centralized Owner Control for Physical NFC &amp; Dynamic QR Cards.
            </h1>
            <p className="text-base sm:text-lg text-slate-600 max-w-2xl leading-relaxed">
              Manufacture, import, and assign serialized NFC/QR cards to authorized retailers. Retailers scan and activate cards in seconds using their Owner-shared portal link while the Owner retains governance over accounts, approvals, transfers, and live destinations.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Button
                size="lg"
                className="bg-indigo-600 hover:bg-indigo-700 text-white"
                onClick={() => onNavigate(role === 'owner' ? '/owner' : role === 'retailer' ? '/retailer' : '/login')}
              >
                {role ? 'Go to Workspace' : 'Owner Console Sign In'}
                <ArrowRight className="h-4 w-4 ml-2" />
              </Button>
            </div>

            <div className="grid grid-cols-3 gap-4 pt-4 border-t border-slate-200 max-w-lg">
              <div>
                <div className="font-mono text-xl font-bold text-slate-900 tabular-nums">/c/:slug</div>
                <div className="text-xs text-slate-500 mt-0.5">Unified QR + NFC Route</div>
              </div>
              <div>
                <div className="font-mono text-xl font-bold text-slate-900 tabular-nums">1,000+</div>
                <div className="text-xs text-slate-500 mt-0.5">Batch CSV Card Import</div>
              </div>
              <div>
                <div className="font-mono text-xl font-bold text-slate-900 tabular-nums">RBAC</div>
                <div className="text-xs text-slate-500 mt-0.5">Strict Role Governance</div>
              </div>
            </div>
          </div>

          {/* Crisp System Architecture Card */}
          <div className="lg:col-span-5">
            <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-5">
              <div className="flex items-center justify-between border-b border-slate-100 pb-4">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Synchronized Card Record
                  </div>
                  <div className="font-mono text-sm font-semibold text-slate-900 mt-0.5">
                    NFC-2026-0042 · Metal NFC Card
                  </div>
                </div>
                <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-md">
                  Active
                </span>
              </div>

              <div className="space-y-3">
                <div className="flex items-start gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200/80">
                  <QrCode className="h-5 w-5 text-indigo-600 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900">Permanent Card Endpoint</div>
                    <div className="font-mono text-xs text-slate-600 truncate mt-0.5">
                      https://yourcompany.com/c/9kP4mR2xQv7T
                    </div>
                  </div>
                </div>

                <div className="flex items-start gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200/80">
                  <ScanLine className="h-5 w-5 text-indigo-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-semibold text-slate-900">Single-Use Retailer Activation</div>
                    <div className="text-xs text-slate-600 mt-0.5">
                      Camera scan auto-identifies assigned card, validates authorization, and activates once via atomic transaction.
                    </div>
                  </div>
                </div>

                <div className="flex items-start gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200/80">
                  <ShieldCheck className="h-5 w-5 text-indigo-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-semibold text-slate-900">Owner Approval Governance</div>
                    <div className="text-xs text-slate-600 mt-0.5">
                      Post-activation link changes and card transfers remain locked until explicitly approved by the Owner.
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Role Architecture Grid */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 pb-20">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <div className="w-10 h-10 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center mb-4">
              <Lock className="h-5 w-5" />
            </div>
            <h2 className="font-display text-lg font-semibold text-slate-900">Owner / Super Admin</h2>
            <p className="mt-2 text-sm text-slate-600 leading-relaxed">
              Full inventory provisioning, Owner-only account management &amp; retailer password resets, card assignments, approvals, and immutable audit logs.
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <div className="w-10 h-10 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center mb-4">
              <Users className="h-5 w-5" />
            </div>
            <h2 className="font-display text-lg font-semibold text-slate-900">Authorized Retailer</h2>
            <p className="mt-2 text-sm text-slate-600 leading-relaxed">
              Private invite-link workspace with a mobile scanner (&ldquo;SCAN YOUR CARD&rdquo;) to activate assigned cards and submit link-change requests.
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <div className="w-10 h-10 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center mb-4">
              <CreditCard className="h-5 w-5" />
            </div>
            <h2 className="font-display text-lg font-semibold text-slate-900">Public Card Routing</h2>
            <p className="mt-2 text-sm text-slate-600 leading-relaxed">
              Every QR scan and NFC tap hits the exact same <code className="font-mono text-xs">/c/:slug</code> endpoint—redirecting immediately or serving the customer&apos;s public digital profile with zero PII exposure.
            </p>
          </div>
        </div>

        <div className="mt-8 rounded-xl border border-slate-200 bg-white p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
            <p className="text-sm text-slate-700">
              Public account creation is disabled. Additional Owner accounts are provisioned strictly inside the Owner Dashboard, and Retailers sign in only via the private link shared by the Owner.
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => onNavigate('/login')}>
            Owner Sign In
          </Button>
        </div>
      </section>
    </div>
  );
}

