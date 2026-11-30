import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Copy,
  CreditCard,
  Globe,
  Nfc,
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
  identifyScannedCardForRetailer,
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

interface RetailerScanPageProps {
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

export function RetailerScanPage({
  retailer,
  retailerUid,
  baseUrl,
  requireCustomerEmail,
  onActivationComplete,
  onNavigateSection,
}: RetailerScanPageProps) {
  const [lookingUp, setLookingUp] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [identifiedCard, setIdentifiedCard] = useState<CardRecord | null>(null);

  const activationDraft = useFormDraft<ActivationDraftState>({
    uid: retailerUid,
    formId: 'retailer-scan-activation',
    recordId: identifiedCard?.id || 'pending',
    initialData: {
      ...DEFAULT_ACTIVATION_DRAFT,
      destinationType: identifiedCard?.allowedModes[0] || 'direct_url',
    },
    serverUpdatedAt: identifiedCard?.updatedAt,
    enabled: Boolean(identifiedCard && !lookupError),
  });

  const { customerName, customerEmail, destinationType, directUrl, profileData } = activationDraft.data;

  // Step 6 confirmation + result
  const [showConfirm, setShowConfirm] = useState(false);
  const [activating, setActivating] = useState(false);
  const [activationError, setActivationError] = useState<string | null>(null);
  const [activatedSuccess, setActivatedSuccess] = useState<{
    cardCode: string;
    permanentUrl: string;
  } | null>(null);

  const resetScanner = () => {
    activationDraft.clearDraft();
    setIdentifiedCard(null);
    setLookupError(null);
    setShowConfirm(false);
    setActivationError(null);
    setActivatedSuccess(null);
  };

  const handleDetected = async (rawValue: string) => {
    setLookingUp(true);
    setLookupError(null);
    setIdentifiedCard(null);
    setActivatedSuccess(null);
    try {
      const res = await identifyScannedCardForRetailer({
        rawScan: rawValue,
        retailerUid,
      });
      if (!res.card || res.errorReason) {
        setIdentifiedCard(res.card);
        setLookupError(res.errorReason || 'Card is not eligible for activation.');
        return;
      }

      setIdentifiedCard(res.card);
      setShowConfirm(false);
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : 'Unable to identify scanned card.');
    } finally {
      setLookingUp(false);
    }
  };

  const handleConfirmActivate = async () => {
    if (!identifiedCard) return;
    setActivating(true);
    setActivationError(null);
    try {
      const cardCode = identifiedCard.cardCode;
      const slug = identifiedCard.slug;
      await activateCardAtomicallyByRetailer({
        card: identifiedCard,
        retailer,
        retailerUid,
        customerName,
        customerEmail,
        destinationType,
        directUrl,
        profileData,
      });
      activationDraft.clearDraft();
      await onActivationComplete();
      setActivatedSuccess({
        cardCode,
        permanentUrl: buildPermanentCardUrl(baseUrl, slug),
      });
    } catch (err) {
      setActivationError(err instanceof Error ? err.message : 'Card activation failed.');
    } finally {
      setActivating(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-xs font-semibold uppercase tracking-widest text-indigo-700">
            Retailer Activation Terminal
          </div>
          <h1 className="font-display text-[26px] sm:text-[30px] font-[650] tracking-[-0.03em] text-slate-900 mt-0.5">
            SCAN YOUR CARD
          </h1>
        </div>
        {(identifiedCard || lookupError || activatedSuccess) && (
          <Button type="button" variant="outline" size="sm" onClick={resetScanner}>
            <RotateCcw className="h-4 w-4 mr-1.5" />
            Scan Another Card
          </Button>
        )}
      </div>

      {/* Step 6 Success Result */}
      {activatedSuccess ? (
        <div className="bg-white border border-emerald-200 rounded-2xl p-6 sm:p-8 text-center space-y-4 shadow-sm">
          <div className="mx-auto w-14 h-14 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <CheckCircle2 className="h-8 w-8" />
          </div>
          <h2 className="type-page-title">Card Activated Successfully!</h2>
          <p className="text-sm text-slate-600 max-w-md mx-auto">
            Card <span className="font-mono font-semibold text-slate-900">{activatedSuccess.cardCode}</span> is now live for both QR scans and NFC taps. Future link changes require Owner approval.
          </p>

          <div className="max-w-md mx-auto rounded-xl bg-slate-50 border border-slate-200 p-3 flex items-center justify-between gap-2">
            <code className="font-mono text-xs text-slate-800 truncate">{activatedSuccess.permanentUrl}</code>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void navigator.clipboard.writeText(activatedSuccess.permanentUrl)}
            >
              <Copy className="h-3.5 w-3.5" />
            </Button>
          </div>

          <div className="flex flex-wrap justify-center gap-3 pt-2">
            <Button onClick={resetScanner} className="bg-indigo-600 hover:bg-indigo-700 text-white">
              <ScanLine className="h-4 w-4 mr-2" />
              Scan Next Card
            </Button>
            <Button variant="outline" onClick={() => onNavigateSection('activated')}>
              View Activated Cards
            </Button>
          </div>
        </div>
      ) : (
        <>
          {/* Step 1: Camera & Manual Scanner */}
          {!identifiedCard && (
            <QrCameraScanner onDetected={(val) => void handleDetected(val)} disabled={lookingUp} />
          )}

          {lookingUp && (
            <div className="bg-white border border-slate-200 rounded-xl p-6 text-center text-sm text-slate-600">
              Verifying card record and retailer authorization…
            </div>
          )}

          {lookupError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 p-4 flex items-start gap-3 text-sm text-rose-900"
            >
              <AlertCircle className="h-5 w-5 text-rose-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold">Activation Not Permitted</div>
                <div>{lookupError}</div>
              </div>
            </div>
          )}

          {/* Step 2 & 3: Auto-Identified Card Metadata */}
          {identifiedCard && !lookupError && (
            <div className="space-y-6">
              <DraftStatusBanner
                saveStatus={activationDraft.saveStatus}
                hasRestoredDraft={activationDraft.hasRestoredDraft}
                restoredAt={activationDraft.restoredAt}
                hasServerConflict={activationDraft.hasServerConflict}
                onDiscard={() =>
                  activationDraft.discardDraft({
                    ...DEFAULT_ACTIVATION_DRAFT,
                    destinationType: identifiedCard.allowedModes[0] || 'direct_url',
                  })
                }
                onApplyConflictDraft={activationDraft.applyConflictingDraft}
                onKeepServerData={activationDraft.keepServerData}
              />

              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-700">
                    <ShieldCheck className="h-4 w-4" />
                    Card Verified &amp; Eligible for Activation
                  </div>
                  <span className="font-mono text-xs font-semibold px-2.5 py-1 rounded bg-indigo-50 text-indigo-700">
                    {identifiedCard.status}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
                  <div>
                    <div className="text-xs text-slate-500">Card Name</div>
                    <div className="font-semibold text-slate-900 mt-0.5">{identifiedCard.name}</div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">Card ID</div>
                    <div className="font-mono font-semibold text-slate-900 mt-0.5">{identifiedCard.cardCode}</div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">Card Type</div>
                    <div className="font-medium text-slate-800 mt-0.5">
                      {CARD_TYPE_LABELS[identifiedCard.cardType]}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">Assigned Retailer</div>
                    <div className="font-medium text-slate-800 mt-0.5">
                      {identifiedCard.assignedRetailerName || retailer.name}
                    </div>
                  </div>
                </div>
              </div>

              {/* Step 4 & 5: Customer + Destination Form */}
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
                        onChange={(e) =>
                          activationDraft.setDraftData((p) => ({ ...p, customerName: e.target.value }))
                        }
                        placeholder="e.g. Jordan Patel"
                        required
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="cust-email">
                        Customer Email {requireCustomerEmail ? '*' : '(Optional)'}
                      </Label>
                      <Input
                        id="cust-email"
                        type="email"
                        value={customerEmail}
                        onChange={(e) =>
                          activationDraft.setDraftData((p) => ({ ...p, customerEmail: e.target.value }))
                        }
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
                      {identifiedCard.allowedModes.includes('direct_url') && (
                        <button
                          type="button"
                          onClick={() =>
                            activationDraft.setDraftData((p) => ({ ...p, destinationType: 'direct_url' }))
                          }
                          className={`p-3.5 rounded-xl border text-left transition-colors ${
                            destinationType === 'direct_url'
                              ? 'border-indigo-600 bg-indigo-50/70'
                              : 'border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <div className="font-semibold text-sm text-slate-900">Mode A: Direct URL</div>
                          <div className="text-xs text-slate-600 mt-0.5">
                            Redirect directly to website, Instagram, LinkedIn, or Google Review.
                          </div>
                        </button>
                      )}

                      {identifiedCard.allowedModes.includes('digital_profile') && (
                        <button
                          type="button"
                          onClick={() =>
                            activationDraft.setDraftData((p) => ({
                              ...p,
                              destinationType: 'digital_profile',
                            }))
                          }
                          className={`p-3.5 rounded-xl border text-left transition-colors ${
                            destinationType === 'digital_profile'
                              ? 'border-indigo-600 bg-indigo-50/70'
                              : 'border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <div className="font-semibold text-sm text-slate-900">Mode B: Digital Profile</div>
                          <div className="text-xs text-slate-600 mt-0.5">
                            Public business profile card with multiple links enabled by Owner.
                          </div>
                        </button>
                      )}

                      {identifiedCard.allowedModes.includes('ai_review') && (
                        <button
                          type="button"
                          onClick={() =>
                            activationDraft.setDraftData((p) => ({
                              ...p,
                              destinationType: 'ai_review',
                            }))
                          }
                          className={`p-3.5 rounded-xl border text-left transition-colors ${
                            destinationType === 'ai_review'
                              ? 'border-indigo-600 bg-indigo-50/70'
                              : 'border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <div className="font-semibold text-sm text-slate-900">Mode C: AI Review Experience</div>
                          <div className="text-xs text-slate-600 mt-0.5">
                            Guided multi-language AI review assistant with internal feedback &amp; Google Reviews.
                          </div>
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
                        onChange={(e) =>
                          activationDraft.setDraftData((p) => ({ ...p, directUrl: e.target.value }))
                        }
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
                          onChange={(e) =>
                            activationDraft.setDraftData((prev) => ({
                              ...prev,
                              profileData: { ...prev.profileData, businessName: e.target.value },
                            }))
                          }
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
                          onChange={(e) =>
                            activationDraft.setDraftData((prev) => ({
                              ...prev,
                              profileData: { ...prev.profileData, avatarUrl: e.target.value },
                            }))
                          }
                          placeholder="https://example.com/logo.png"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="ai-rev-google">Google Review URL</Label>
                        <Input
                          id="ai-rev-google"
                          type="url"
                          value={profileData.googleReview || ''}
                          onChange={(e) =>
                            activationDraft.setDraftData((prev) => ({
                              ...prev,
                              profileData: { ...prev.profileData, googleReview: e.target.value },
                            }))
                          }
                          placeholder="https://g.page/r/..."
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      {ALL_PROFILE_FIELDS.filter((f) =>
                        identifiedCard.allowedProfileFields.includes(f.key)
                      ).map((field) => (
                        <div key={field.key} className="space-y-1.5">
                          <Label htmlFor={`prof-${field.key}`}>{field.label}</Label>
                          <Input
                            id={`prof-${field.key}`}
                            value={profileData[field.key] || ''}
                            onChange={(e) =>
                              activationDraft.setDraftData((prev) => ({
                                ...prev,
                                profileData: { ...prev.profileData, [field.key]: e.target.value },
                              }))
                            }
                            placeholder={field.placeholder}
                          />
                        </div>
                      ))}
                    </div>
                  )}

                  {activationError && (
                    <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                      {activationError}
                    </div>
                  )}

                  <div className="flex justify-end gap-3 pt-2">
                    <Button type="button" variant="outline" onClick={resetScanner}>
                      Cancel
                    </Button>
                    <Button type="submit" className="bg-indigo-600 hover:bg-indigo-700 text-white">
                      Review Activation Summary
                      <ArrowRight className="h-4 w-4 ml-2" />
                    </Button>
                  </div>
                </form>
              ) : (
                /* Step 6: Confirmation Summary */
                <div className="bg-white border border-indigo-200 rounded-xl p-6 space-y-5 shadow-sm">
                  <div className="flex items-center gap-2 text-base font-display font-bold text-slate-900">
                    <CreditCard className="h-5 w-5 text-indigo-600" />
                    Confirm One-Time Card Activation
                  </div>

                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2 text-sm">
                    <div className="flex justify-between">
                      <span className="text-slate-500">Card ID:</span>
                      <span className="font-mono font-semibold text-slate-900">{identifiedCard.cardCode}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Customer:</span>
                      <span className="font-semibold text-slate-900">{customerName}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Mode:</span>
                      <span className="font-semibold text-slate-900">
                        {destinationType === 'direct_url'
                          ? 'Direct URL Redirect'
                          : destinationType === 'ai_review'
                            ? 'AI Review Experience'
                            : 'Digital Profile Page'}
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
                        <Nfc className="h-3.5 w-3.5" /> Permanent QR/NFC URL:
                      </span>
                      <span className="font-mono text-xs text-slate-700 break-all">
                        {buildPermanentCardUrl(baseUrl, identifiedCard.slug)}
                      </span>
                    </div>
                  </div>

                  <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3.5 py-2.5">
                    Important: Once activated, you will not be able to edit this destination directly. Subsequent changes require submitting a Link Change Request for Owner approval.
                  </p>

                  {activationError && (
                    <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                      {activationError}
                    </div>
                  )}

                  <div className="flex justify-end gap-3">
                    <Button type="button" variant="outline" disabled={activating} onClick={() => setShowConfirm(false)}>
                      Back to Edit
                    </Button>
                    <Button
                      type="button"
                      className="bg-emerald-600 hover:bg-emerald-700 text-white"
                      disabled={activating}
                      onClick={() => void handleConfirmActivate()}
                    >
                      {activating ? 'Activating Atomically…' : 'Confirm & Activate Card'}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
