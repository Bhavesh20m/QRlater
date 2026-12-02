import React, { useState } from 'react';
import {
  CheckCircle2,
  CreditCard,
  Nfc,
  QrCode,
  ScanLine,
  UserCheck,
} from 'lucide-react';
import { Button } from '../../components/ui/button.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Label } from '../../components/ui/label.tsx';
import { DraftStatusBanner } from '../../components/DraftStatusBanner.tsx';
import { useAuth } from '../../context/AuthContext.tsx';
import { useFormDraft } from '../../lib/useFormDraft.ts';
import { formatDateTime } from '../../shared/validation.ts';
import type {
  CardActivationRecord,
  CardRecord,
  LinkChangeRequestRecord,
  RetailerRecord,
} from '../../types/platform.ts';

interface RetailerDashboardPageProps {
  section: 'overview' | 'profile';
  retailer: RetailerRecord | null;
  cards: CardRecord[];
  activations: CardActivationRecord[];
  linkRequests: LinkChangeRequestRecord[];
  onNavigateSection: (section: string) => void;
}

export function RetailerDashboardPage({
  section,
  retailer,
  cards,
  activations,
  linkRequests,
  onNavigateSection,
}: RetailerDashboardPageProps) {
  const { account, updateOwnDisplayName } = useAuth();
  const profileDraft = useFormDraft<{ displayName: string }>({
    uid: account?.uid,
    formId: 'retailer-profile',
    recordId: account?.uid || 'self',
    initialData: { displayName: account?.displayName || '' },
    serverUpdatedAt: retailer?.updatedAt,
    enabled: section === 'profile',
  });
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);

  if (section === 'profile') {
    const saveProfile = async (e: React.FormEvent) => {
      e.preventDefault();
      setSavingProfile(true);
      setProfileMsg(null);
      try {
        await updateOwnDisplayName(profileDraft.data.displayName);
        profileDraft.clearDraft();
        setProfileMsg('Profile updated.');
      } catch (err) {
        setProfileMsg(err instanceof Error ? err.message : 'Unable to update profile.');
      } finally {
        setSavingProfile(false);
      }
    };

    return (
      <div className="max-w-xl space-y-6">
        <div>
          <h1 className="type-page-title">Retailer Profile</h1>
          <p className="text-sm text-slate-600 mt-1">
            Your authorized reseller account details and status.
          </p>
        </div>

        <DraftStatusBanner
          saveStatus={profileDraft.saveStatus}
          hasRestoredDraft={profileDraft.hasRestoredDraft}
          restoredAt={profileDraft.restoredAt}
          hasServerConflict={profileDraft.hasServerConflict}
          onDiscard={() => profileDraft.discardDraft({ displayName: account?.displayName || '' })}
          onApplyConflictDraft={profileDraft.applyConflictingDraft}
          onKeepServerData={profileDraft.keepServerData}
        />

        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">Retailer Name</div>
              <div className="mt-1 font-medium text-slate-900">{retailer?.name || account?.displayName}</div>
            </div>
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">Account Status</div>
              <div className="mt-1 font-medium text-emerald-700 capitalize">{retailer?.status || 'active'}</div>
            </div>
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">Authorized Email</div>
              <div className="mt-1 font-mono text-xs text-slate-800">{account?.email}</div>
            </div>
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">Access Mode</div>
              <div className="mt-1 text-slate-800">Owner-Managed Credential</div>
            </div>
          </div>

          <form onSubmit={saveProfile} className="pt-4 border-t border-slate-100 space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="ret-display-name">Display Name</Label>
              <Input
                id="ret-display-name"
                value={profileDraft.data.displayName}
                onChange={(e) => profileDraft.setDraftData({ displayName: e.target.value })}
                required
              />
            </div>
            {profileMsg && <div className="text-xs text-indigo-700">{profileMsg}</div>}
            <Button type="submit" disabled={savingProfile}>
              <UserCheck className="h-4 w-4 mr-2" />
              {savingProfile ? 'Saving…' : 'Save Display Name'}
            </Button>
          </form>
        </div>
      </div>
    );
  }

  const availableAssigned = cards.filter((c) => c.status === 'Assigned').length;
  const activatedCount = cards.filter((c) => c.status === 'Activated' || c.status === 'Change Requested').length;

  return (
    <div className="space-y-6">
      {/* Retailer Metrics (no sales/commission metrics) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Assigned Cards</span>
            <CreditCard className="h-4 w-4 text-slate-400" />
          </div>
          <div className="mt-2 font-mono type-stat">{cards.length}</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Ready to Activate</span>
            <QrCode className="h-4 w-4 text-indigo-500" />
          </div>
          <div className="mt-2 font-mono type-stat text-indigo-700">{availableAssigned}</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Activated Cards</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="mt-2 font-mono type-stat text-emerald-700">{activatedCount}</div>
        </div>
      </div>

      {/* Dedicated Configure Card Area */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <Nfc className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-display font-semibold text-slate-900">Configure a Card</h2>
              <p className="mt-0.5 text-sm text-slate-600">
                Scan one of your assigned cards to activate it and set the customer destination.
              </p>
            </div>
          </div>
          <Button
            type="button"
            className="shrink-0 bg-indigo-600 hover:bg-indigo-700 text-white"
            onClick={() => onNavigateSection('scan')}
          >
            <ScanLine className="h-4 w-4 mr-1.5" />
            Configure Cards
          </Button>
        </div>
      </div>

      {/* Recent Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display font-semibold text-slate-900">Recent Activations</h2>
            <button
              type="button"
              onClick={() => onNavigateSection('activated')}
              className="text-xs font-medium text-indigo-600 hover:underline"
            >
              View All
            </button>
          </div>
          {activations.length === 0 ? (
            <p className="text-sm text-slate-500 py-6 text-center">
              No card activations yet. Configure a card to see activity here.
            </p>
          ) : (
            <div className="divide-y divide-slate-100">
              {activations.slice(0, 5).map((act) => (
                <div key={act.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900 truncate">
                      {act.customerName} · <span className="font-mono text-xs">{act.cardCode}</span>
                    </div>
                    <div className="text-xs text-slate-500 truncate mt-0.5">
                      {act.initialDestinationSummary || act.destinationType}
                    </div>
                  </div>
                  <span className="text-xs text-slate-400 shrink-0">{formatDateTime(act.activatedAt)}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display font-semibold text-slate-900">Recent Link-Change Requests</h2>
            <button
              type="button"
              onClick={() => onNavigateSection('requests')}
              className="text-xs font-medium text-indigo-600 hover:underline"
            >
              View All
            </button>
          </div>
          {linkRequests.length === 0 ? (
            <p className="text-sm text-slate-500 py-6 text-center">No link-change requests submitted.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {linkRequests.slice(0, 5).map((req) => (
                <div key={req.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900 truncate">
                      {req.cardCode} · {req.cardName}
                    </div>
                    <div className="text-xs text-slate-500 truncate mt-0.5">
                      {req.proposedDirectUrl || 'Digital Profile Update'}
                    </div>
                  </div>
                  <span
                    className={`text-xs font-semibold px-2 py-0.5 rounded capitalize shrink-0 ${
                      req.status === 'approved'
                        ? 'bg-emerald-50 text-emerald-700'
                        : req.status === 'rejected'
                          ? 'bg-rose-50 text-rose-700'
                          : 'bg-amber-50 text-amber-800'
                    }`}
                  >
                    {req.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
