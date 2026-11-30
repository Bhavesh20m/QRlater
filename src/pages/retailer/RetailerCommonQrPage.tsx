import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Copy,
  CreditCard,
  Globe,
  RotateCcw,
  ScanLine,
  ShieldCheck,
  User,
} from 'lucide-react';
import { DraftStatusBanner } from '../../components/DraftStatusBanner.tsx';
import { QrCameraScanner } from '../../components/QrCameraScanner.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Label } from '../../components/ui/label.tsx';
import {
  activateCardAtomicallyByRetailer,
  completeBatchCardSetup,
  reserveNextBatchCard,
} from '../../lib/platformService.ts';
import { useFormDraft } from '../../lib/useFormDraft.ts';
import { buildPermanentCardUrl } from '../../shared/validation.ts';
import {
  ALL_PROFILE_FIELDS,
  CARD_TYPE_LABELS,
  type AllowedDestinationMode,
  type CardRecord,
  type ProfileData,
  type RetailerRecord,
} from '../../types/platform.ts';

interface Props {
  retailer: RetailerRecord;
  retailerUid: string;
  baseUrl: string;
  requireCustomerEmail: boolean;
  onActivationComplete: () => Promise<void>;
  onNavigateSection: (section: string) => void;
}

interface ActivationDraftState {
  customerName: string;
  customerEmail: string;
  destinationType: AllowedDestinationMode;
  directUrl: string;
  profileData: ProfileData;
}

const DEFAULT_ACTIVATION_DRAFT: ActivationDraftState = {
  customerName: '',
  customerEmail: '',
  destinationType: 'direct_url',
  directUrl: '',
  profileData: {},
};

export function RetailerCommonQrPage({
  retailer,
  retailerUid,
  baseUrl,
  requireCustomerEmail,
  onActivationComplete,
  onNavigateSection,
}: Props) {
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [batchInfo, setBatchInfo] = useState<{
    token: string;
    batchCode: string;
    retailerName: string;
    total: number;
    configured: number;
    pending: number;
  } | null>(null);
  const [reservedCard, setReservedCard] = useState<CardRecord | null>(null);
  const [reservationId, setReservationId] = useState<string | null>(null);
  const [sequenceNumber, setSequenceNumber] = useState<number | null>(null);
  const [completed, setCompleted] = useState(false);

  const activationDraft = useFormDraft<ActivationDraftState>({
    uid: retailerUid,
    formId: 'retailer-commonqr-activation',
    recordId: reservedCard?.id || 'pending',
    initialData: {
      ...DEFAULT_ACTIVATION_DRAFT,
      destinationType: reservedCard?.allowedModes[0] || 'direct_url',
    },
    serverUpdatedAt: reservedCard?.updatedAt,
    enabled: Boolean(reservedCard && !scanError),
  });
  const { customerName, customerEmail, destinationType, directUrl, profileData } = activationDraft.data;

  const [showConfirm, setShowConfirm] = useState(false);
  const [activating, setActivating] = useState(false);
  const [activationError, setActivationError] = useState<string | null>(null);
  const [successCard, setSuccessCard] = useState<string | null>(null);

  const reset = () => {
    activationDraft.clearDraft();
    setReservedCard(null);
    setReservationId(null);
    setSequenceNumber(null);
    setBatchInfo(null);
    setScanError(null);
    setShowConfirm(false);
    setActivationError(null);
    setSuccessCard(null);
    setCompleted(false);
  };

  const handleDetected = async (rawValue: string) => {
    setScanning(true);
    setScanError(null);
    setReservedCard(null);
    setSuccessCard(null);
    try {
      const token = rawValue.trim();
      const res = await reserveNextBatchCard({ token, retailerUid, retailerId: retailer.id });
      if (res.status === 'denied') {
        setScanError(res.reason);
        return;
      }
      if (res.status === 'busy') {
        setScanError(res.reason);
        return;
      }
      if (res.status === 'completed') {
        setBatchInfo({
          token,
          batchCode: res.batch.batchCode,
          retailerName: res.batch.retailerName,
          total: res.batch.totalCards,
          configured: res.batch.configuredCount,
          pending: res.batch.pendingCount,
        });
        setCompleted(true);
        return;
      }
      // card
      setBatchInfo({
        token,
        batchCode: res.batch.batchCode,
        retailerName: res.batch.retailerName,
        total: res.batch.totalCards,
        configured: res.batch.configuredCount,
        pending: res.batch.pendingCount,
      });
      setReservedCard(res.card);
      setReservationId(res.setup.reservationId || null);
      setSequenceNumber(res.setup.sequenceNumber ?? null);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Unable to process Common QR.');
    } finally {
      setScanning(false);
    }
  };

  const handleConfirmActivate = async () => {
    if (!reservedCard || !batchInfo || !reservationId) return;
    setActivating(true);
    setActivationError(null);
    try {
      await activateCardAtomicallyByRetailer({
        card: reservedCard,
        retailer,
        retailerUid,
        customerName,
        customerEmail,
        destinationType,
        directUrl,
        profileData,
      });
      await completeBatchCardSetup({
        token: batchInfo.token,
        retailerUid,
        cardId: reservedCard.id,
        reservationId,
      });
      activationDraft.clearDraft();
      await onActivationComplete();
      setSuccessCard(reservedCard.cardCode);
      setBatchInfo((b) =>
        b ? { ...b, configured: b.configured + 1, pending: Math.max(0, b.pending - 1) } : b
      );
    } catch (err) {
      setActivationError(err instanceof Error ? err.message : 'Card configuration failed.');
    } finally {
      setActivating(false);
    }
  };

  const progress = batchInfo ? `${batchInfo.configured} / ${batchInfo.total}` : '';

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-xs font-semibold uppercase tracking-widest text-indigo-700">
            Sequential Card Setup
          </div>
          <h1 className="font-display text-[26px] sm:text-[30px] font-[650] tracking-[-0.03em] text-slate-900 mt-0.5">
            Configure Cards
          </h1>
        </div>
        {(reservedCard !== null || scanError !== null) && (
          <Button type="button" variant="outline" size="sm" onClick={reset}>
            <RotateCcw className="h-4 w-4 mr-1.5" />
            Configure Another Card
          </Button>
        )}
      </div>

      {batchInfo && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2 text-sm">
          <div className="flex justify-between"><span className="text-slate-500">Batch ID:</span><span className="font-mono font-semibold">{batchInfo.batchCode}</span></div>
          <div className="flex justify-between"><span className="text-slate-500">Retailer:</span><span className="font-semibold">{batchInfo.retailerName}</span></div>
          <div className="flex justify-between"><span className="text-slate-500">Progress:</span><span className="font-semibold">{progress}</span></div>
          <div className="flex justify-between"><span className="text-slate-500">Configured:</span><span>{batchInfo.configured}</span></div>
          <div className="flex justify-between"><span className="text-slate-500">Pending:</span><span>{batchInfo.pending}</span></div>
          {reservedCard && (
            <div className="flex justify-between"><span className="text-slate-500">Current Card:</span><span className="font-mono font-semibold">{reservedCard.cardCode}</span></div>
          )}
          {sequenceNumber !== null && (
            <div className="flex justify-between"><span className="text-slate-500">Sequence:</span><span className="font-semibold">{sequenceNumber} of {batchInfo?.total}</span></div>
          )}
        </div>
      )}

      {completed && (
        <div className="bg-white border border-emerald-200 rounded-2xl p-6 text-center space-y-3">
          <div className="mx-auto w-14 h-14 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <CheckCircle2 className="h-8 w-8" />
          </div>
          <h2 className="type-page-title">All Assigned Cards Successfully Configured</h2>
          <p className="text-sm text-slate-600">Batch {batchInfo?.batchCode} is complete.</p>
          <Button onClick={reset}>Configure Another Batch</Button>
        </div>
      )}

      {successCard && !completed && (
        <div className="bg-white border border-emerald-200 rounded-2xl p-6 text-center space-y-3">
          <div className="mx-auto w-14 h-14 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <CheckCircle2 className="h-8 w-8" />
          </div>
          <h2 className="font-display text-[19px] font-[620] tracking-[-0.025em] text-slate-900">Card Successfully Configured</h2>
          <p className="text-sm text-slate-600">Card <span className="font-mono font-semibold">{successCard}</span> is configured.</p>
          <p className="text-sm font-semibold text-indigo-700">Configure the Next Card to Continue.</p>
          <Button onClick={reset} className="bg-indigo-600 hover:bg-indigo-700 text-white">
            <ScanLine className="h-4 w-4 mr-2" /> Configure Next Card
          </Button>
        </div>
      )}

      {scanError && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 flex items-start gap-3 text-sm text-rose-900">
          <AlertCircle className="h-5 w-5 text-rose-600 shrink-0 mt-0.5" />
          <div>{scanError}</div>
        </div>
      )}

      {scanning && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 text-center text-sm text-slate-600">
          Processing Common QR…
        </div>
      )}

      {!reservedCard && !completed && !successCard && !scanning && (
        <QrCameraScanner onDetected={(val) => void handleDetected(val)} disabled={scanning} />
      )}

      {reservedCard && !successCard && !completed && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-700">
                <ShieldCheck className="h-4 w-4" />
                Card Reserved &amp; Eligible
              </div>
              <span className="font-mono text-xs font-semibold px-2.5 py-1 rounded bg-indigo-50 text-indigo-700">
                {reservedCard.status}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
              <div>
                <div className="text-xs text-slate-500">Card Name</div>
                <div className="font-semibold text-slate-900 mt-0.5">{reservedCard.name}</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Card ID</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5">{reservedCard.cardCode}</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Card Type</div>
                <div className="font-medium text-slate-800 mt-0.5">{CARD_TYPE_LABELS[reservedCard.cardType]}</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Batch</div>
                <div className="font-medium text-slate-800 mt-0.5">{batchInfo?.batchCode}</div>
              </div>
            </div>
          </div>

          {!showConfirm ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setActivationError(null);
                setShowConfirm(true);
              }}
              className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <User className="h-4 w-4 text-indigo-600" />
                Step 1 — Customer Information
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="cust-name">Customer Name *</Label>
                  <Input
                    id="cust-name"
                    value={customerName}
                    onChange={(e) => activationDraft.setDraftData((p) => ({ ...p, customerName: e.target.value }))}
                    placeholder="e.g. Jordan Patel"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="cust-email">Customer Email {requireCustomerEmail ? '*' : '(Optional)'}</Label>
                  <Input
                    id="cust-email"
                    type="email"
                    value={customerEmail}
                    onChange={(e) => activationDraft.setDraftData((p) => ({ ...p, customerEmail: e.target.value }))}
                    placeholder="customer@company.com"
                    required={requireCustomerEmail}
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 space-y-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <Globe className="h-4 w-4 text-indigo-600" />
                  Step 2 — Destination Mode (Owner Permitted)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {reservedCard.allowedModes.includes('direct_url') && (
                    <button
                      type="button"
                      onClick={() => activationDraft.setDraftData((p) => ({ ...p, destinationType: 'direct_url' }))}
                      className={`p-3.5 rounded-xl border text-left transition-colors ${destinationType === 'direct_url' ? 'border-indigo-600 bg-indigo-50/70' : 'border-slate-200 hover:bg-slate-50'}`}
                    >
                      <div className="font-semibold text-sm text-slate-900">Mode A: Direct URL</div>
                      <div className="text-xs text-slate-600 mt-0.5">Redirect directly to website, Instagram, LinkedIn, or Google Review.</div>
                    </button>
                  )}
                  {reservedCard.allowedModes.includes('digital_profile') && (
                    <button
                      type="button"
                      onClick={() => activationDraft.setDraftData((p) => ({ ...p, destinationType: 'digital_profile' }))}
                      className={`p-3.5 rounded-xl border text-left transition-colors ${destinationType === 'digital_profile' ? 'border-indigo-600 bg-indigo-50/70' : 'border-slate-200 hover:bg-slate-50'}`}
                    >
                      <div className="font-semibold text-sm text-slate-900">Mode B: Digital Profile</div>
                      <div className="text-xs text-slate-600 mt-0.5">Public business profile card with multiple links enabled by Owner.</div>
                    </button>
                  )}
                  {reservedCard.allowedModes.includes('ai_review') && (
                    <button
                      type="button"
                      onClick={() => activationDraft.setDraftData((p) => ({ ...p, destinationType: 'ai_review' }))}
                      className={`p-3.5 rounded-xl border text-left transition-colors ${destinationType === 'ai_review' ? 'border-indigo-600 bg-indigo-50/70' : 'border-slate-200 hover:bg-slate-50'}`}
                    >
                      <div className="font-semibold text-sm text-slate-900">Mode C: AI Review Experience</div>
                      <div className="text-xs text-slate-600 mt-0.5">Guided multi-language AI review assistant with internal feedback &amp; Google Reviews.</div>
                    </button>
                  )}
                </div>
              </div>

              {destinationType === 'direct_url' ? (
                <div className="space-y-1.5">
                  <Label htmlFor="direct-url-input">Destination HTTPS URL *</Label>
                  <Input
                    id="direct-url-input"
                    type="url"
                    value={directUrl}
                    onChange={(e) => activationDraft.setDraftData((p) => ({ ...p, directUrl: e.target.value }))}
                    placeholder="https://instagram.com/customerbrand"
                    required
                  />
                </div>
              ) : destinationType === 'ai_review' ? (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div className="space-y-1.5">
                    <Label htmlFor="ai-rev-bname">Business Name *</Label>
                    <Input
                      id="ai-rev-bname"
                      value={profileData.businessName || ''}
                      onChange={(e) => activationDraft.setDraftData((prev) => ({ ...prev, profileData: { ...prev.profileData, businessName: e.target.value } }))}
                      placeholder="Business Name"
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="ai-rev-logo">Logo URL (Optional)</Label>
                    <Input
                      id="ai-rev-logo"
                      type="url"
                      value={profileData.avatarUrl || ''}
                      onChange={(e) => activationDraft.setDraftData((prev) => ({ ...prev, profileData: { ...prev.profileData, avatarUrl: e.target.value } }))}
                      placeholder="https://example.com/logo.png"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="ai-rev-google">Google Review URL</Label>
                    <Input
                      id="ai-rev-google"
                      type="url"
                      value={profileData.googleReview || ''}
                      onChange={(e) => activationDraft.setDraftData((prev) => ({ ...prev, profileData: { ...prev.profileData, googleReview: e.target.value } }))}
                      placeholder="https://g.page/r/..."
                    />
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  {ALL_PROFILE_FIELDS.filter((f) => reservedCard.allowedProfileFields.includes(f.key)).map((field) => (
                    <div key={field.key} className="space-y-1.5">
                      <Label htmlFor={`prof-${field.key}`}>{field.label}</Label>
                      <Input
                        id={`prof-${field.key}`}
                        value={profileData[field.key] || ''}
                        onChange={(e) => activationDraft.setDraftData((prev) => ({ ...prev, profileData: { ...prev.profileData, [field.key]: e.target.value } }))}
                        placeholder={field.placeholder}
                      />
                    </div>
                  ))}
                </div>
              )}

              {activationError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{activationError}</div>
              )}

              <div className="flex justify-end gap-3 pt-2">
                <Button type="button" variant="outline" onClick={reset}>Cancel</Button>
                <Button type="submit" className="bg-indigo-600 hover:bg-indigo-700 text-white">
                  Review Activation Summary
                  <ArrowRight className="h-4 w-4 ml-2" />
                </Button>
              </div>
            </form>
          ) : (
            <div className="bg-white border border-indigo-200 rounded-xl p-6 space-y-5 shadow-sm">
              <div className="flex items-center gap-2 text-base font-display font-bold text-slate-900">
                <CreditCard className="h-5 w-5 text-indigo-600" />
                Confirm Card Configuration
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-slate-500">Card ID:</span>
                  <span className="font-mono font-semibold text-slate-900">{reservedCard.cardCode}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Customer:</span>
                  <span className="font-semibold text-slate-900">{customerName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Mode:</span>
                  <span className="font-semibold text-slate-900">
                    {destinationType === 'direct_url' ? 'Direct URL Redirect' : destinationType === 'ai_review' ? 'AI Review Experience' : 'Digital Profile Page'}
                  </span>
                </div>
                {destinationType === 'direct_url' && (
                  <div className="flex justify-between gap-4">
                    <span className="text-slate-500 shrink-0">Destination:</span>
                    <span className="font-mono text-xs text-indigo-700 break-all">{directUrl}</span>
                  </div>
                )}
                <div className="flex justify-between gap-4 pt-2 border-t border-slate-200">
                  <span className="text-slate-500 flex items-center gap-1">
                    <CreditCard className="h-3.5 w-3.5" /> Permanent URL:
                  </span>
                  <span className="font-mono text-xs text-slate-700 break-all">{buildPermanentCardUrl(baseUrl, reservedCard.slug)}</span>
                </div>
              </div>
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3.5 py-2.5">
                Important: Once configured, subsequent changes require submitting a Link Change Request for Owner approval.
              </p>
              {activationError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{activationError}</div>
              )}
              <div className="flex justify-end gap-3">
                <Button type="button" variant="outline" disabled={activating} onClick={() => setShowConfirm(false)}>Back to Edit</Button>
                <Button
                  type="button"
                  className="bg-emerald-600 hover:bg-emerald-700 text-white"
                  disabled={activating}
                  onClick={() => void handleConfirmActivate()}
                >
                  {activating ? 'Configuring…' : 'Confirm & Configure Card'}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
