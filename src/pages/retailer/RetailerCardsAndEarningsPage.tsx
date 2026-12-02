import React, { useState } from 'react';
import {
  ArrowRightLeft,
  CheckCircle2,
  Edit3,
  QrCode,
} from 'lucide-react';
import { Button } from '../../components/ui/button.tsx';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../components/ui/dialog.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Label } from '../../components/ui/label.tsx';
import { CardQrNfcModal } from '../../components/CardQrNfcModal.tsx';
import { DraftStatusBanner } from '../../components/DraftStatusBanner.tsx';
import { submitCardTransferRequest, submitLinkChangeRequest } from '../../lib/platformService.ts';
import { useFormDraft } from '../../lib/useFormDraft.ts';
import { formatDateTime } from '../../shared/validation.ts';
import {
  ALL_PROFILE_FIELDS,
  CARD_TYPE_LABELS,
  type AllowedDestinationMode,
  type CardRecord,
  type CardTransferRequestRecord,
  type LinkChangeRequestRecord,
  type ProfileData,
  type RetailerRecord,
} from '../../types/platform.ts';

interface RetailerCardsAndEarningsPageProps {
  section: 'assigned' | 'activated' | 'requests';
  retailer: RetailerRecord;
  retailerUid: string;
  baseUrl: string;
  nfcInstructions: string;
  allowTransferRequests: boolean;
  cards: CardRecord[];
  linkRequests: LinkChangeRequestRecord[];
  transferRequests: CardTransferRequestRecord[];
  onRefresh: () => Promise<void>;
  onNavigateSection: (section: string) => void;
}

interface LinkChangeDraftState {
  proposedMode: AllowedDestinationMode;
  proposedUrl: string;
  proposedProfile: ProfileData;
  changeReason: string;
}

export function RetailerCardsAndEarningsPage({
  section,
  retailer,
  retailerUid,
  baseUrl,
  nfcInstructions,
  allowTransferRequests,
  cards,
  linkRequests,
  transferRequests,
  onRefresh,
  onNavigateSection,
}: RetailerCardsAndEarningsPageProps) {
  const [qrModalCard, setQrModalCard] = useState<CardRecord | null>(null);
  const [changeTarget, setChangeTarget] = useState<CardRecord | null>(null);
  const [transferTarget, setTransferTarget] = useState<CardRecord | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const initialLinkDraft: LinkChangeDraftState = {
    proposedMode: changeTarget
      ? changeTarget.destinationType === 'digital_profile'
        ? 'digital_profile'
        : changeTarget.destinationType === 'ai_review'
          ? 'ai_review'
          : changeTarget.allowedModes[0] || 'direct_url'
      : 'direct_url',
    proposedUrl: changeTarget?.directUrl || '',
    proposedProfile: changeTarget?.profileData || {},
    changeReason: '',
  };

  const linkChangeDraft = useFormDraft<LinkChangeDraftState>({
    uid: retailerUid,
    formId: 'retailer-link-change',
    recordId: changeTarget?.id || 'none',
    initialData: initialLinkDraft,
    serverUpdatedAt: changeTarget?.updatedAt,
    enabled: Boolean(changeTarget),
  });

  const transferDraft = useFormDraft<{ reason: string }>({
    uid: retailerUid,
    formId: 'retailer-transfer-request',
    recordId: transferTarget?.id || 'none',
    initialData: { reason: '' },
    serverUpdatedAt: transferTarget?.updatedAt,
    enabled: Boolean(transferTarget),
  });

  const openChangeModal = (card: CardRecord) => {
    setChangeTarget(card);
    setErrorMsg(null);
  };

  const handleSubmitLinkChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!changeTarget) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await submitLinkChangeRequest({
        card: changeTarget,
        retailer,
        retailerUid,
        proposedDestinationType: linkChangeDraft.data.proposedMode,
        proposedDirectUrl: linkChangeDraft.data.proposedUrl,
        proposedProfileData: linkChangeDraft.data.proposedProfile,
        reason: linkChangeDraft.data.changeReason,
      });
      linkChangeDraft.clearDraft();
      await onRefresh();
      setChangeTarget(null);
      setFeedback('Your request has been sent to the administrator.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to submit request.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferTarget) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await submitCardTransferRequest({
        card: transferTarget,
        retailer,
        retailerUid,
        reason: transferDraft.data.reason,
      });
      transferDraft.clearDraft();
      await onRefresh();
      setTransferTarget(null);
      setFeedback('Card reassignment request sent to the administrator.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to submit transfer request.');
    } finally {
      setSubmitting(false);
    }
  };

  if (section === 'requests') {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="type-page-title">Link Change &amp; Transfer Requests</h1>
          <p className="text-sm text-slate-600 mt-1">
            Track requests awaiting Owner review. Active destinations remain live until approved.
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Card</th>
                  <th className="px-4 py-3">Proposed Destination</th>
                  <th className="px-4 py-3">Reason</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Submitted</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {linkRequests.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                      No link-change requests submitted yet.
                    </td>
                  </tr>
                ) : (
                  linkRequests.map((r) => (
                    <tr key={r.id}>
                      <td className="px-4 py-3">
                        <div className="font-mono font-semibold text-slate-900">{r.cardCode}</div>
                        <div className="text-xs text-slate-500">{r.cardName}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="text-xs font-medium text-slate-700 capitalize">
                          {r.proposedDestinationType.replace('_', ' ')}
                        </div>
                        <div className="font-mono text-xs text-indigo-700 truncate max-w-xs">
                          {r.proposedDirectUrl ||
                            (r.proposedDestinationType === 'ai_review'
                              ? r.proposedProfileData?.businessName || 'AI Review Experience'
                              : r.proposedProfileData?.displayName || 'Profile Update')}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {r.reason || '—'}
                        {r.adminNote && <div className="mt-1 text-slate-500">Admin note: {r.adminNote}</div>}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`text-xs font-semibold px-2 py-0.5 rounded capitalize ${
                            r.status === 'approved'
                              ? 'bg-emerald-50 text-emerald-700'
                              : r.status === 'rejected'
                                ? 'bg-rose-50 text-rose-700'
                                : 'bg-amber-50 text-amber-800'
                          }`}
                        >
                          {r.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-500">{formatDateTime(r.createdAt)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {transferRequests.length > 0 && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="font-display font-semibold text-slate-900">Card Transfer Requests</h2>
            <div className="divide-y divide-slate-100">
              {transferRequests.map((t) => (
                <div key={t.id} className="py-2.5 flex items-center justify-between text-sm">
                  <div>
                    <span className="font-mono font-semibold">{t.cardCode}</span> ·{' '}
                    <span className="text-slate-600">{t.reason}</span>
                  </div>
                  <span className="text-xs font-semibold capitalize text-slate-700">{t.status}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  const filteredCards =
    section === 'activated'
      ? cards.filter((c) => c.status === 'Activated' || c.status === 'Change Requested')
      : cards;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="type-page-title">
            {section === 'activated' ? 'Activated Cards' : 'Assigned Card Inventory'}
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            {section === 'activated'
              ? 'Cards activated by your account. Submit a Link Change Request for Owner approval.'
              : 'Cards assigned to your account by the Owner.'}
          </p>
        </div>
      </div>

      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{feedback}</span>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Card</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Customer / Destination</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredCards.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                    No cards in this view.
                  </td>
                </tr>
              ) : (
                filteredCards.map((card) => (
                  <tr key={card.id}>
                    <td className="px-4 py-3">
                      <div className="font-mono font-semibold text-slate-900">{card.cardCode}</div>
                      <div className="text-xs text-slate-500">{card.name}</div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">{CARD_TYPE_LABELS[card.cardType]}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`text-xs font-semibold px-2 py-0.5 rounded ${
                          card.status === 'Activated'
                            ? 'bg-emerald-50 text-emerald-700'
                            : card.status === 'Change Requested'
                              ? 'bg-amber-50 text-amber-800'
                              : card.status === 'Assigned'
                                ? 'bg-indigo-50 text-indigo-700'
                                : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {card.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {card.customerName ? (
                        <div>
                          <div className="font-medium text-slate-900">{card.customerName}</div>
                          <div className="font-mono truncate max-w-xs text-slate-500">
                            {card.destinationType === 'ai_review'
                              ? 'AI Review Experience'
                              : card.directUrl || 'Digital Profile'}
                          </div>
                        </div>
                      ) : (
                        'Not activated yet'
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <Button type="button" size="sm" variant="outline" onClick={() => setQrModalCard(card)}>
                          <QrCode className="h-3.5 w-3.5 mr-1" />
                          QR / NFC
                        </Button>
                        {(card.status === 'Activated' || card.status === 'Change Requested') && (
                          <Button type="button" size="sm" variant="outline" onClick={() => openChangeModal(card)}>
                            <Edit3 className="h-3.5 w-3.5 mr-1" />
                            Request Link Change
                          </Button>
                        )}
                        {allowTransferRequests && card.status === 'Assigned' && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setTransferTarget(card);
                              setErrorMsg(null);
                            }}
                          >
                            <ArrowRightLeft className="h-3.5 w-3.5 mr-1" />
                            Transfer
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <CardQrNfcModal
        card={qrModalCard}
        baseUrl={baseUrl}
        nfcInstructions={nfcInstructions}
        open={Boolean(qrModalCard)}
        onClose={() => setQrModalCard(null)}
        showDesignOptions={false}
      />

      {/* Link Change Request Dialog */}
      <Dialog open={Boolean(changeTarget)} onOpenChange={(v) => !v && setChangeTarget(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Request Link Change — {changeTarget?.cardCode}</DialogTitle>
          </DialogHeader>
          {changeTarget && (
            <form onSubmit={handleSubmitLinkChange} className="space-y-4 mt-2">
              <DraftStatusBanner
                saveStatus={linkChangeDraft.saveStatus}
                hasRestoredDraft={linkChangeDraft.hasRestoredDraft}
                restoredAt={linkChangeDraft.restoredAt}
                hasServerConflict={linkChangeDraft.hasServerConflict}
                onDiscard={() => linkChangeDraft.discardDraft(initialLinkDraft)}
                onApplyConflictDraft={linkChangeDraft.applyConflictingDraft}
                onKeepServerData={linkChangeDraft.keepServerData}
              />

              <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3">
                The current live destination stays active until the Owner reviews and approves this request.
              </div>

              <div className="flex flex-wrap gap-2">
                {changeTarget.allowedModes.includes('direct_url') && (
                  <Button
                    type="button"
                    size="sm"
                    variant={linkChangeDraft.data.proposedMode === 'direct_url' ? 'default' : 'outline'}
                    onClick={() =>
                      linkChangeDraft.setDraftData((p) => ({ ...p, proposedMode: 'direct_url' }))
                    }
                  >
                    Direct URL
                  </Button>
                )}
                {changeTarget.allowedModes.includes('digital_profile') && (
                  <Button
                    type="button"
                    size="sm"
                    variant={linkChangeDraft.data.proposedMode === 'digital_profile' ? 'default' : 'outline'}
                    onClick={() =>
                      linkChangeDraft.setDraftData((p) => ({ ...p, proposedMode: 'digital_profile' }))
                    }
                  >
                    Digital Profile
                  </Button>
                )}
                {changeTarget.allowedModes.includes('ai_review') && (
                  <Button
                    type="button"
                    size="sm"
                    variant={linkChangeDraft.data.proposedMode === 'ai_review' ? 'default' : 'outline'}
                    onClick={() =>
                      linkChangeDraft.setDraftData((p) => ({ ...p, proposedMode: 'ai_review' }))
                    }
                  >
                    AI Review Experience
                  </Button>
                )}
              </div>

              {linkChangeDraft.data.proposedMode === 'direct_url' ? (
                <div className="space-y-1.5">
                  <Label htmlFor="lcr-url">Proposed New HTTPS URL *</Label>
                  <Input
                    id="lcr-url"
                    type="url"
                    value={linkChangeDraft.data.proposedUrl}
                    onChange={(e) =>
                      linkChangeDraft.setDraftData((p) => ({ ...p, proposedUrl: e.target.value }))
                    }
                    placeholder="https://newdestination.com"
                    required
                  />
                </div>
              ) : linkChangeDraft.data.proposedMode === 'ai_review' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="lcr-ai-bname" className="text-xs">
                      Business Name *
                    </Label>
                    <Input
                      id="lcr-ai-bname"
                      value={linkChangeDraft.data.proposedProfile.businessName || ''}
                      onChange={(e) =>
                        linkChangeDraft.setDraftData((prev) => ({
                          ...prev,
                          proposedProfile: { ...prev.proposedProfile, businessName: e.target.value },
                        }))
                      }
                      placeholder="Business Name"
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="lcr-ai-google" className="text-xs">
                      Google Review URL
                    </Label>
                    <Input
                      id="lcr-ai-google"
                      type="url"
                      value={linkChangeDraft.data.proposedProfile.googleReview || ''}
                      onChange={(e) =>
                        linkChangeDraft.setDraftData((prev) => ({
                          ...prev,
                          proposedProfile: { ...prev.proposedProfile, googleReview: e.target.value },
                        }))
                      }
                      placeholder="https://g.page/r/..."
                    />
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-64 overflow-y-auto pr-1">
                  {ALL_PROFILE_FIELDS.filter((f) => changeTarget.allowedProfileFields.includes(f.key)).map(
                    (f) => (
                      <div key={f.key} className="space-y-1">
                        <Label htmlFor={`lcr-${f.key}`} className="text-xs">
                          {f.label}
                        </Label>
                        <Input
                          id={`lcr-${f.key}`}
                          value={linkChangeDraft.data.proposedProfile[f.key] || ''}
                          onChange={(e) =>
                            linkChangeDraft.setDraftData((prev) => ({
                              ...prev,
                              proposedProfile: { ...prev.proposedProfile, [f.key]: e.target.value },
                            }))
                          }
                        />
                      </div>
                    )
                  )}
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="lcr-reason">Reason for Change</Label>
                <Input
                  id="lcr-reason"
                  value={linkChangeDraft.data.changeReason}
                  onChange={(e) =>
                    linkChangeDraft.setDraftData((p) => ({ ...p, changeReason: e.target.value }))
                  }
                  placeholder="Customer updated their Instagram handle"
                />
              </div>

              {errorMsg && <div className="text-xs text-rose-700 bg-rose-50 p-2 rounded">{errorMsg}</div>}

              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setChangeTarget(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={submitting} className="bg-indigo-600 hover:bg-indigo-700 text-white">
                  {submitting ? 'Submitting…' : 'Submit Request to Owner'}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Transfer Request Dialog */}
      <Dialog open={Boolean(transferTarget)} onOpenChange={(v) => !v && setTransferTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Request Card Transfer — {transferTarget?.cardCode}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmitTransfer} className="space-y-4 mt-2">
            <DraftStatusBanner
              saveStatus={transferDraft.saveStatus}
              hasRestoredDraft={transferDraft.hasRestoredDraft}
              restoredAt={transferDraft.restoredAt}
              hasServerConflict={transferDraft.hasServerConflict}
              onDiscard={() => transferDraft.discardDraft({ reason: '' })}
              onApplyConflictDraft={transferDraft.applyConflictingDraft}
              onKeepServerData={transferDraft.keepServerData}
            />
            <div className="space-y-1.5">
              <Label htmlFor="trf-reason">Reason for Reassignment *</Label>
              <Input
                id="trf-reason"
                value={transferDraft.data.reason}
                onChange={(e) => transferDraft.setDraftData({ reason: e.target.value })}
                placeholder="Reassign unused stock to downtown branch"
                required
              />
            </div>
            {errorMsg && <div className="text-xs text-rose-700">{errorMsg}</div>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setTransferTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? 'Sending…' : 'Send Transfer Request'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
