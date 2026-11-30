import React, { useState } from 'react';
import { ArrowRight, Check, X } from 'lucide-react';
import { Button } from '../../components/ui/button.tsx';
import { Input } from '../../components/ui/input.tsx';
import { DraftStatusBanner } from '../../components/DraftStatusBanner.tsx';
import {
  reviewLinkChangeRequestByOwner,
  reviewTransferRequestByOwner,
} from '../../lib/platformService.ts';
import { useFormDraft } from '../../lib/useFormDraft.ts';
import { formatDateTime } from '../../shared/validation.ts';
import type {
  CardRecord,
  CardTransferRequestRecord,
  LinkChangeRequestRecord,
  RetailerRecord,
} from '../../types/platform.ts';

interface OwnerApprovalsPageProps {
  ownerUid: string;
  linkRequests: LinkChangeRequestRecord[];
  transferRequests: CardTransferRequestRecord[];
  retailers: RetailerRecord[];
  cards: CardRecord[];
  onRefresh: () => Promise<void>;
}

interface ApprovalsDraftState {
  notes: Record<string, string>;
  targetRetailers: Record<string, string>;
}

const EMPTY_APPROVALS_DRAFT: ApprovalsDraftState = {
  notes: {},
  targetRetailers: {},
};

export function OwnerApprovalsPage({
  ownerUid,
  linkRequests,
  transferRequests,
  retailers,
  cards,
  onRefresh,
}: OwnerApprovalsPageProps) {
  const approvalsDraft = useFormDraft<ApprovalsDraftState>({
    uid: ownerUid,
    formId: 'owner-approvals-notes',
    recordId: 'queue',
    initialData: EMPTY_APPROVALS_DRAFT,
  });

  const notes = approvalsDraft.data.notes || {};
  const targetRetailers = approvalsDraft.data.targetRetailers || {};

  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pendingLinks = linkRequests.filter((r) => r.status === 'pending');
  const reviewedLinks = linkRequests.filter((r) => r.status !== 'pending');
  const pendingTransfers = transferRequests.filter((t) => t.status === 'pending');

  const clearEntryFromDraft = (entryId: string) => {
    approvalsDraft.setDraftData((prev) => {
      const nextNotes = { ...(prev.notes || {}) };
      const nextTargets = { ...(prev.targetRetailers || {}) };
      delete nextNotes[entryId];
      delete nextTargets[entryId];
      return { notes: nextNotes, targetRetailers: nextTargets };
    });
  };

  const handleReviewLink = async (req: LinkChangeRequestRecord, decision: 'approved' | 'rejected') => {
    setBusyId(req.id);
    setError(null);
    try {
      await reviewLinkChangeRequestByOwner({
        ownerUid,
        request: req,
        decision,
        adminNote: notes[req.id] || '',
      });
      clearEntryFromDraft(req.id);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to review link request.');
    } finally {
      setBusyId(null);
    }
  };

  const handleReviewTransfer = async (req: CardTransferRequestRecord, decision: 'approved' | 'rejected') => {
    setBusyId(req.id);
    setError(null);
    try {
      const card = cards.find((c) => c.id === req.cardId);
      const chosenRetailerId = targetRetailers[req.id];
      const targetRetailer = retailers.find((r) => r.id === chosenRetailerId && r.status === 'active') || null;
      if (decision === 'approved' && (!targetRetailer || !card)) {
        throw new Error('Select an active target retailer before approving a card transfer.');
      }
      await reviewTransferRequestByOwner({
        ownerUid,
        request: req,
        decision,
        targetRetailer,
        card,
        adminNote: notes[req.id] || '',
      });
      clearEntryFromDraft(req.id);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to process transfer request.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="type-page-title">Owner Approval Queue</h1>
        <p className="text-sm text-slate-600 mt-0.5">
          Review retailer link-change requests and card transfer requests. Permanent QR and NFC URLs remain unchanged on approval.
        </p>
      </div>

      <DraftStatusBanner
        saveStatus={approvalsDraft.saveStatus}
        hasRestoredDraft={approvalsDraft.hasRestoredDraft}
        restoredAt={approvalsDraft.restoredAt}
        onDiscard={() => approvalsDraft.discardDraft(EMPTY_APPROVALS_DRAFT)}
      />

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div>
      )}

      {/* Pending Link Change Requests */}
      <section className="space-y-4">
        <h2 className="font-display text-lg font-semibold text-slate-900">
          Pending Link-Change Requests ({pendingLinks.length})
        </h2>

        {pendingLinks.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
            No pending link-change requests.
          </div>
        ) : (
          <div className="space-y-4">
            {pendingLinks.map((req) => (
              <div key={req.id} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-slate-900">{req.cardCode}</span>
                      <span className="text-sm text-slate-600">· {req.cardName}</span>
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      Requested by <strong className="text-slate-700">{req.retailerName}</strong> ·{' '}
                      {formatDateTime(req.createdAt)}
                    </div>
                  </div>
                  <span className="text-xs font-semibold px-2.5 py-1 rounded bg-amber-50 text-amber-800">
                    Pending Review
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] gap-3 items-center bg-slate-50 border border-slate-200 rounded-xl p-4 text-xs">
                  <div>
                    <div className="font-semibold uppercase tracking-wider text-slate-500">Current Destination</div>
                    <div className="mt-1 font-mono text-slate-700 break-all">
                      {req.currentSummary || req.currentDestinationType || 'Configured destination'}
                    </div>
                  </div>
                  <ArrowRight className="h-4 w-4 text-slate-400 hidden md:block" />
                  <div>
                    <div className="font-semibold uppercase tracking-wider text-indigo-700">Proposed Destination</div>
                    <div className="mt-1 font-mono text-indigo-800 break-all">
                      {req.proposedDestinationType === 'direct_url'
                        ? req.proposedDirectUrl
                        : req.proposedDestinationType === 'ai_review'
                          ? `AI Review Experience (${req.proposedProfileData?.businessName || 'Configured review experience'})`
                          : `Digital Profile (${req.proposedProfileData?.displayName || 'Updated fields'})`}
                    </div>
                  </div>
                </div>

                {req.reason && (
                  <div className="text-xs text-slate-700">
                    <span className="font-semibold">Retailer Reason:</span> {req.reason}
                  </div>
                )}

                <div className="flex flex-col sm:flex-row gap-3 pt-1">
                  <Input
                    value={notes[req.id] || ''}
                    onChange={(e) =>
                      approvalsDraft.setDraftData((prev) => ({
                        ...prev,
                        notes: { ...(prev.notes || {}), [req.id]: e.target.value },
                      }))
                    }
                    placeholder="Optional internal admin note…"
                    className="flex-1 h-9 text-sm"
                  />
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      className="bg-emerald-600 hover:bg-emerald-700 text-white"
                      disabled={busyId === req.id}
                      onClick={() => void handleReviewLink(req, 'approved')}
                    >
                      <Check className="h-4 w-4 mr-1.5" />
                      Approve &amp; Update Live
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={busyId === req.id}
                      onClick={() => void handleReviewLink(req, 'rejected')}
                    >
                      <X className="h-4 w-4 mr-1.5" />
                      Reject
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Pending Card Transfer Requests */}
      <section className="space-y-4">
        <h2 className="font-display text-lg font-semibold text-slate-900">
          Pending Card Transfer Requests ({pendingTransfers.length})
        </h2>
        {pendingTransfers.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-6 text-center text-sm text-slate-500">
            No pending card transfer requests.
          </div>
        ) : (
          <div className="space-y-3">
            {pendingTransfers.map((tr) => (
              <div key={tr.id} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <div className="flex justify-between items-center">
                  <div>
                    <span className="font-mono font-bold text-slate-900">{tr.cardCode}</span>
                    <p className="text-xs text-slate-600 mt-0.5">Reason: {tr.reason}</p>
                  </div>
                  <span className="text-xs text-slate-400">{formatDateTime(tr.createdAt)}</span>
                </div>
                <div className="flex flex-wrap gap-3 items-center">
                  <select
                    aria-label="Target Retailer"
                    value={targetRetailers[tr.id] || ''}
                    onChange={(e) =>
                      approvalsDraft.setDraftData((prev) => ({
                        ...prev,
                        targetRetailers: { ...(prev.targetRetailers || {}), [tr.id]: e.target.value },
                      }))
                    }
                    className="h-9 rounded-lg border border-slate-200 px-3 text-sm bg-white"
                  >
                    <option value="">Select destination retailer…</option>
                    {retailers
                      .filter((r) => r.status === 'active' && r.id !== tr.fromRetailerId)
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name} ({r.email})
                        </option>
                      ))}
                  </select>
                  <Button
                    size="sm"
                    className="bg-emerald-600 hover:bg-emerald-700 text-white"
                    disabled={busyId === tr.id}
                    onClick={() => void handleReviewTransfer(tr, 'approved')}
                  >
                    Approve Transfer
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={busyId === tr.id}
                    onClick={() => void handleReviewTransfer(tr, 'rejected')}
                  >
                    Reject
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Historical Reviewed Requests */}
      {reviewedLinks.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-display text-lg font-semibold text-slate-900">Recently Reviewed Link Requests</h2>
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Card</th>
                    <th className="px-4 py-3">Retailer</th>
                    <th className="px-4 py-3">Proposed Target</th>
                    <th className="px-4 py-3">Decision</th>
                    <th className="px-4 py-3">Reviewed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {reviewedLinks.slice(0, 20).map((r) => (
                    <tr key={r.id}>
                      <td className="px-4 py-3 font-mono font-semibold">{r.cardCode}</td>
                      <td className="px-4 py-3 text-slate-700">{r.retailerName}</td>
                      <td className="px-4 py-3 font-mono text-xs truncate max-w-xs">
                        {r.proposedDirectUrl ||
                          (r.proposedDestinationType === 'ai_review'
                            ? `AI Review (${r.proposedProfileData?.businessName || 'Review Page'})`
                            : 'Digital Profile')}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`text-xs font-semibold px-2 py-0.5 rounded capitalize ${
                            r.status === 'approved' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                          }`}
                        >
                          {r.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-500">{formatDateTime(r.reviewedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
