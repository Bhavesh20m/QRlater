import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Pause,
  Play,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  ShieldOff,
  Trash2,
  X,
} from 'lucide-react';
import { Button } from '../../components/ui/button.tsx';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../components/ui/dialog.tsx';
import { Input } from '../../components/ui/input.tsx';
import {
  deleteCommonQrBatches,
  fetchBatchCardSetups,
  revokeCommonQrBatch,
  setCommonQrBatchStatus,
} from '../../lib/platformService.ts';
import { downloadBlob } from '../../lib/bulkPrintExport.ts';
import type {
  AuditLogRecord,
  BatchCardSetupRecord,
  CardActivationRecord,
  CommonQrBatchRecord,
  CommonQrBatchStatus,
} from '../../types/platform.ts';

interface OwnerCommonQrBatchesPageProps {
  ownerUid: string;
  batches: CommonQrBatchRecord[];
  auditLogs: AuditLogRecord[];
  activations: CardActivationRecord[];
  onRefresh: () => Promise<void>;
}

const STATUS_STYLES: Record<CommonQrBatchStatus, string> = {
  active: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  completed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  suspended: 'bg-amber-50 text-amber-800 border-amber-200',
  revoked: 'bg-rose-50 text-rose-700 border-rose-200',
};

function timestampMs(value: unknown): number {
  if (!value) return 0;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof value === 'object') {
    const obj = value as { toDate?: () => Date; seconds?: number };
    if (typeof obj.toDate === 'function') return obj.toDate().getTime();
    if (typeof obj.seconds === 'number') return obj.seconds * 1000;
  }
  return 0;
}

function formatDate(value: unknown): string {
  const ms = timestampMs(value);
  if (!ms) return '—';
  return new Date(ms).toLocaleString();
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function OwnerCommonQrBatchesPage({
  ownerUid,
  batches,
  auditLogs,
  activations,
  onRefresh,
}: OwnerCommonQrBatchesPageProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | CommonQrBatchStatus>('all');
  const [detail, setDetail] = useState<CommonQrBatchRecord | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [setups, setSetups] = useState<BatchCardSetupRecord[] | null>(null);
  const [setupsError, setSetupsError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deleteTargets, setDeleteTargets] = useState<CommonQrBatchRecord[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return batches
      .filter((b) => (statusFilter === 'all' ? true : b.status === statusFilter))
      .filter((b) =>
        term
          ? b.batchCode.toLowerCase().includes(term) ||
            b.retailerName.toLowerCase().includes(term) ||
            b.cardCodes.some((c) => c.toLowerCase().includes(term))
          : true
      )
      .sort((a, b) => timestampMs(b.createdAt) - timestampMs(a.createdAt));
  }, [batches, search, statusFilter]);

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedBatches = useMemo(
    () => batches.filter((b) => selectedIdSet.has(b.id)),
    [batches, selectedIdSet]
  );
  const allFilteredSelected =
    filtered.length > 0 && filtered.every((b) => selectedIdSet.has(b.id));
  const selectedCardCount = selectedBatches.reduce((sum, b) => sum + b.totalCards, 0);

  const toggleSelectAllFiltered = (checked: boolean) => {
    const filteredIds = filtered.map((b) => b.id);
    if (checked) {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...filteredIds])));
    } else {
      const filteredSet = new Set(filteredIds);
      setSelectedIds((prev) => prev.filter((id) => !filteredSet.has(id)));
    }
  };

  const openDeleteConfirm = (targets: CommonQrBatchRecord[]) => {
    if (targets.length === 0) return;
    setDeleteError(null);
    setSuccess(null);
    setDeleteTargets(targets);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTargets || deleteTargets.length === 0) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const targets = deleteTargets;
      const { deletedCount } = await deleteCommonQrBatches({ ownerUid, batches: targets });
      const deletedIds = new Set(targets.map((b) => b.id));
      await onRefresh();
      setSelectedIds((prev) => prev.filter((id) => !deletedIds.has(id)));
      setDetail((current) => (current && deletedIds.has(current.id) ? null : current));
      setDeleteTargets(null);
      setSuccess(
        `Deleted ${deletedCount} Common QR batch${deletedCount === 1 ? '' : 'es'}. Fraud-safe card records stay intact.`
      );
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Unable to delete Common QR batches.');
    } finally {
      setDeleting(false);
    }
  };

  const totals = useMemo(
    () => ({
      batches: batches.length,
      active: batches.filter((b) => b.status === 'active').length,
      completed: batches.filter((b) => b.status === 'completed').length,
      cards: batches.reduce((sum, b) => sum + b.totalCards, 0),
      configured: batches.reduce((sum, b) => sum + b.configuredCount, 0),
      pending: batches.reduce((sum, b) => sum + b.pendingCount, 0),
      failed: batches.reduce((sum, b) => sum + b.failedCount, 0),
    }),
    [batches]
  );

  const batchAudit = useMemo(() => {
    if (!detail) return [];
    return auditLogs
      .filter((log) => log.targetEntityId === detail.id)
      .sort((a, b) => timestampMs(b.createdAt) - timestampMs(a.createdAt));
  }, [auditLogs, detail]);

  const openDetail = async (batch: CommonQrBatchRecord) => {
    setDetail(batch);
    setQrError(null);
    setQrDataUrl(null);
    setSetups(null);
    setSetupsError(null);
    void fetchBatchCardSetups(batch.id)
      .then(setSetups)
      .catch((err: unknown) =>
        setSetupsError(err instanceof Error ? err.message : 'Could not load card setup status.')
      );
    if (!batch.commonQrToken) {
      setQrError('The raw QR token is not stored for this batch, so the QR cannot be re-displayed.');
      return;
    }
    try {
      const QRCode = (await import('qrcode')).default;
      const dataUrl = await QRCode.toDataURL(batch.commonQrToken, { width: 320, margin: 2 });
      setQrDataUrl(dataUrl);
    } catch (err) {
      setQrError(err instanceof Error ? err.message : 'Could not render QR.');
    }
  };

  const handleToggleStatus = async (batch: CommonQrBatchRecord) => {
    const next = batch.status === 'suspended' ? 'active' : 'suspended';
    if (!window.confirm(`${next === 'suspended' ? 'Suspend' : 'Reactivate'} Common QR ${batch.batchCode}?`)) {
      return;
    }
    setBusyId(batch.id);
    setError(null);
    try {
      await setCommonQrBatchStatus({ ownerUid, batchId: batch.id, status: next });
      await onRefresh();
      setDetail((current) => (current && current.id === batch.id ? { ...current, status: next } : current));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update batch status.');
    } finally {
      setBusyId(null);
    }
  };

  const printQr = () => {
    if (!qrDataUrl || !detail) return;
    const win = window.open('', '_blank');
    if (!win) return;
    win.document.write(
      `<html><head><title>Common QR ${detail.batchCode}</title></head><body style="font-family:sans-serif;text-align:center;padding:40px"><h2>${detail.retailerName}</h2><p>Batch ${detail.batchCode} — ${detail.totalCards} assigned cards</p><img src="${qrDataUrl}" style="width:320px;height:320px" /><p>Scan in the Retailer portal to configure cards one by one.</p></body></html>`
    );
    win.document.close();
    win.focus();
    win.print();
  };

  const batchActivations = useMemo(() => {
    if (!detail) return [];
    const ids = new Set(detail.cardIds);
    return activations
      .filter((a) => ids.has(a.cardId))
      .sort((a, b) => timestampMs(b.activatedAt) - timestampMs(a.activatedAt))
      .slice(0, 20);
  }, [activations, detail]);

  const handleRevoke = async (batch: CommonQrBatchRecord) => {
    if (!window.confirm(`Revoke Common QR ${batch.batchCode}? Retailers will no longer be able to configure cards with it.`)) {
      return;
    }
    setBusyId(batch.id);
    setError(null);
    try {
      await revokeCommonQrBatch({ ownerUid, batchId: batch.id });
      await onRefresh();
      setDetail((current) => (current && current.id === batch.id ? { ...current, status: 'revoked' } : current));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke batch.');
    } finally {
      setBusyId(null);
    }
  };

  const exportCsv = () => {
    const header = [
      'Batch ID',
      'Batch Code',
      'Retailer',
      'Status',
      'Total Cards',
      'Configured',
      'Pending',
      'Failed',
      'Card Codes',
      'Created',
      'Last Activity',
    ];
    const rows = filtered.map((b) => [
      b.id,
      b.batchCode,
      b.retailerName,
      b.status,
      b.totalCards,
      b.configuredCount,
      b.pendingCount,
      b.failedCount,
      b.cardCodes.join(' '),
      formatDate(b.createdAt),
      formatDate(b.lastActivityAt || b.updatedAt),
    ]);
    const csv = [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\n');
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `common-qr-batches-${Date.now()}.csv`);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-xs font-semibold uppercase tracking-widest text-indigo-700">
            Owner Monitoring
          </div>
          <h1 className="font-display text-[26px] sm:text-[30px] font-[650] tracking-[-0.03em] text-slate-900 mt-0.5">
            Common QR Batches
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            One Common QR per retailer batch. Cards are configured sequentially by the retailer.
          </p>
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => void onRefresh()}>
            <RefreshCw className="h-4 w-4 mr-1.5" /> Refresh
          </Button>
          <Button type="button" size="sm" onClick={exportCsv} disabled={filtered.length === 0}>
            <Download className="h-4 w-4 mr-1.5" /> Export CSV
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: 'Batches', value: totals.batches, note: `${totals.active} active` },
          { label: 'Assigned Cards', value: totals.cards, note: `${totals.completed} completed batches` },
          { label: 'Configured', value: totals.configured, note: 'Saved activations' },
          { label: 'Pending', value: totals.pending, note: `${totals.failed} failed` },
        ].map((stat) => (
          <div key={stat.label} className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="text-xs font-medium text-slate-500">{stat.label}</div>
            <div className="type-page-title mt-1">{stat.value}</div>
            <div className="text-xs text-slate-500 mt-0.5">{stat.note}</div>
          </div>
        ))}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search batch, retailer or card code"
            className="pl-9"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | CommonQrBatchStatus)}
          className="h-10 rounded-md border border-slate-300 bg-white px-3 text-sm"
        >
          <option value="all">All statuses</option>
          <option value="active">Active</option>
          <option value="completed">Completed</option>
          <option value="suspended">Suspended</option>
          <option value="revoked">Revoked</option>
        </select>
      </div>

      {success && (
        <div className="animate-fade-slide rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-start gap-2">
          <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" /> {success}
        </div>
      )}

      {error && (
        <div role="alert" className="animate-fade-slide rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" /> {error}
        </div>
      )}

      {selectedBatches.length > 0 && (
        <div className="animate-toolbar-in rounded-xl border border-rose-200 bg-rose-50/60 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-rose-800 tabular-nums">
            {selectedBatches.length} batch{selectedBatches.length === 1 ? '' : 'es'} selected ·{' '}
            {selectedCardCount} assigned card{selectedCardCount === 1 ? '' : 's'}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setSelectedIds([])}>
              Clear selection
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={deleting}
              onClick={() => openDeleteConfirm(selectedBatches)}
            >
              <Trash2 className="h-3.5 w-3.5 mr-1.5" />
              Delete selected ({selectedBatches.length})
            </Button>
          </div>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wider text-slate-500">
            <tr>
              <th className="px-4 py-3 w-10">
                <input
                  type="checkbox"
                  aria-label="Select all batches in this view"
                  checked={allFilteredSelected}
                  onChange={(e) => toggleSelectAllFiltered(e.target.checked)}
                />
              </th>
              <th className="px-4 py-3">Batch</th>
              <th className="px-4 py-3">Retailer</th>
              <th className="px-4 py-3">Progress</th>
              <th className="px-4 py-3">Pending</th>
              <th className="px-4 py-3">Failed</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Last Activity</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-4 py-10 text-center text-slate-500">
                  No Common QR batches yet. Assign cards to a retailer to create one.
                </td>
              </tr>
            ) : (
              filtered.map((batch, index) => {
                const percent = batch.totalCards > 0 ? Math.round((batch.configuredCount / batch.totalCards) * 100) : 0;
                const isSelected = selectedIdSet.has(batch.id);
                return (
                  <tr
                    key={batch.id}
                    className={`animate-row-in ${isSelected ? 'bg-rose-50/40' : 'hover:bg-slate-50/70'}`}
                    style={{ animationDelay: `${Math.min(index, 12) * 22}ms` }}
                  >
                    <td className="px-4 py-3">
                      <input
                        type="checkbox"
                        aria-label={`Select batch ${batch.batchCode}`}
                        checked={isSelected}
                        onChange={(e) =>
                          setSelectedIds((prev) =>
                            e.target.checked
                              ? Array.from(new Set([...prev, batch.id]))
                              : prev.filter((id) => id !== batch.id)
                          )
                        }
                      />
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-mono font-semibold text-slate-900">{batch.batchCode}</div>
                      <div className="text-xs text-slate-500">{batch.totalCards} cards</div>
                    </td>
                    <td className="px-4 py-3 text-slate-800">{batch.retailerName}</td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">
                        {batch.configuredCount} / {batch.totalCards}
                      </div>
                      <div className="w-28 h-1.5 rounded-full bg-slate-100 mt-1 overflow-hidden">
                        <div className="h-full bg-indigo-600 bar-anim" style={{ width: `${percent}%` }} />
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-800">{batch.pendingCount}</td>
                    <td className="px-4 py-3">
                      <span className={batch.failedCount > 0 ? 'text-rose-700 font-semibold' : 'text-slate-500'}>
                        {batch.failedCount}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex px-2 py-0.5 rounded-full border text-xs font-semibold capitalize ${STATUS_STYLES[batch.status]}`}>
                        {batch.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {formatDate(batch.lastActivityAt || batch.updatedAt || batch.createdAt)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1.5">
                        <Button type="button" variant="outline" size="sm" onClick={() => void openDetail(batch)}>
                          <QrCode className="h-3.5 w-3.5 mr-1" /> View QR
                        </Button>
                        {(batch.status === 'active' || batch.status === 'suspended') && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busyId === batch.id}
                            onClick={() => void handleToggleStatus(batch)}
                          >
                            {batch.status === 'active' ? (
                              <><Pause className="h-3.5 w-3.5 mr-1" /> Suspend</>
                            ) : (
                              <><Play className="h-3.5 w-3.5 mr-1" /> Reactivate</>
                            )}
                          </Button>
                        )}
                        {batch.status === 'active' && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busyId === batch.id}
                            onClick={() => void handleRevoke(batch)}
                          >
                            <ShieldOff className="h-3.5 w-3.5 mr-1" /> Revoke
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={busyId === batch.id || deleting}
                          aria-label={`Delete batch ${batch.batchCode}`}
                          className="text-rose-600 border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                          onClick={() => openDeleteConfirm([batch])}
                        >
                          <Trash2 className="h-3.5 w-3.5 mr-1" /> Delete
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <Dialog
        open={Boolean(deleteTargets)}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTargets(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              Delete {deleteTargets?.length || 0} Common QR batch
              {(deleteTargets?.length || 0) === 1 ? '' : 'es'}?
            </DialogTitle>
          </DialogHeader>
          {deleteTargets && (
            <div className="space-y-4 pt-1">
              <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  This permanently removes the batch record and its card setup progress. Existing Common QR
                  links stop working and cards return to normal retailer setup. The assigned cards
                  themselves are not deleted.
                </span>
              </div>
              <ul className="max-h-40 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200 text-xs">
                {deleteTargets.slice(0, 8).map((b) => (
                  <li key={b.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span className="font-mono font-semibold text-slate-900">{b.batchCode}</span>
                    <span className="text-slate-500 truncate">
                      {b.retailerName} · {b.totalCards} cards
                    </span>
                  </li>
                ))}
                {deleteTargets.length > 8 && (
                  <li className="px-3 py-2 text-slate-500">+{deleteTargets.length - 8} more batches</li>
                )}
              </ul>
              {deleteError && (
                <div role="alert" className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded p-2">
                  {deleteError}
                </div>
              )}
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={deleting}
                  onClick={() => setDeleteTargets(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={deleting}
                  onClick={() => void handleConfirmDelete()}
                >
                  {deleting
                    ? 'Deleting…'
                    : `Delete ${deleteTargets.length} batch${deleteTargets.length === 1 ? '' : 'es'}`}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(detail)} onOpenChange={(open) => !open && setDetail(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center justify-between gap-3">
              <span className="font-mono text-base">{detail?.batchCode}</span>
              <button type="button" onClick={() => setDetail(null)} className="text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </DialogTitle>
          </DialogHeader>
          {detail && (
            <div className="space-y-4 pt-2">
              <div className="grid grid-cols-2 gap-2 text-sm rounded-xl bg-slate-50 border border-slate-200 p-4">
                <div className="text-slate-500">Retailer</div>
                <div className="font-semibold text-slate-900">{detail.retailerName}</div>
                <div className="text-slate-500">Status</div>
                <div className="font-semibold capitalize text-slate-900">{detail.status}</div>
                <div className="text-slate-500">Configured / Total</div>
                <div className="font-semibold text-slate-900">
                  {detail.configuredCount} / {detail.totalCards}
                </div>
                <div className="text-slate-500">Pending</div>
                <div className="text-slate-900">{detail.pendingCount}</div>
                <div className="text-slate-500">Failed</div>
                <div className="text-slate-900">{detail.failedCount}</div>
                <div className="text-slate-500">Created</div>
                <div className="text-slate-900">{formatDate(detail.createdAt)}</div>
                <div className="text-slate-500">Last activity</div>
                <div className="text-slate-900">{formatDate(detail.lastActivityAt || detail.updatedAt)}</div>
              </div>

              <div className="flex flex-col sm:flex-row gap-4 items-start">
                <div className="w-full sm:w-48 shrink-0 border border-slate-200 rounded-xl p-3 flex flex-col items-center gap-2">
                  {qrDataUrl ? (
                    <>
                      <img src={qrDataUrl} alt={`Common QR for ${detail.batchCode}`} className="w-40 h-40" />
                      <div className="flex gap-2">
                        <a
                          href={qrDataUrl}
                          download={`common-qr-${detail.batchCode}.png`}
                          className="text-xs font-semibold text-indigo-700 hover:underline"
                        >
                          Download
                        </a>
                        {detail.commonQrToken && (
                          <button
                            type="button"
                            onClick={() => void navigator.clipboard.writeText(detail.commonQrToken || '')}
                            className="text-xs font-semibold text-indigo-700 hover:underline"
                          >
                            Copy token
                          </button>
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="text-xs text-slate-500 text-center py-6">
                      {qrError || 'Rendering QR…'}
                    </div>
                  )}
                </div>

                <div className="flex-1 space-y-2">
                  <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Card sequence
                  </div>
                  <div className="max-h-40 overflow-y-auto space-y-1">
                    {detail.cardCodes.map((code, index) => {
                      const setup = setups?.find((s) => s.cardId === detail.cardIds[index]);
                      const configured = setup ? setup.setupStatus === 'configured' : index < detail.configuredCount;
                      const inProgress = setup?.setupStatus === 'in_progress';
                      return (
                        <div key={code} className="flex items-center justify-between gap-2 text-xs border border-slate-100 rounded px-2 py-1">
                          <span className="font-mono text-slate-800">
                            {index + 1}. {code}
                          </span>
                          <span className="flex items-center gap-2">
                            {configured && setup?.configuredAt ? (
                              <span className="text-[10px] text-slate-500">{formatDate(setup.configuredAt)}</span>
                            ) : null}
                            {configured ? (
                              <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                                <CheckCircle2 className="h-3 w-3" /> Configured
                              </span>
                            ) : inProgress ? (
                              <span className="text-amber-700 font-semibold">In progress</span>
                            ) : setup?.setupStatus === 'failed' ? (
                              <span className="text-rose-700 font-semibold">Failed</span>
                            ) : (
                              <span className="text-slate-500">Pending</span>
                            )}
                          </span>
                        </div>
                      );
                    })}
                    {setupsError && (
                      <div className="text-xs text-rose-700">{setupsError}</div>
                    )}
                    {!setups && !setupsError && (
                      <div className="text-xs text-slate-500">Loading card status…</div>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Cards are configured strictly in this order. Progress only advances after a retailer saves a card
                    configuration on the backend.
                  </p>
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                  Card activation history
                </div>
                <div className="max-h-32 overflow-y-auto space-y-1">
                  {batchActivations.length === 0 ? (
                    <div className="text-xs text-slate-500">No cards activated from this batch yet.</div>
                  ) : (
                    batchActivations.map((activation) => (
                      <div key={activation.id} className="flex items-center justify-between gap-2 text-xs border border-slate-100 rounded px-2 py-1">
                        <span className="font-mono text-slate-800">{activation.cardCode}</span>
                        <span className="text-slate-500 truncate">
                          {activation.destinationType} · {activation.retailerName} · {formatDate(activation.activatedAt)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                  Batch audit trail
                </div>
                <div className="max-h-40 overflow-y-auto space-y-1">
                  {batchAudit.length === 0 ? (
                    <div className="text-xs text-slate-500">No audit entries recorded for this batch.</div>
                  ) : (
                    batchAudit.map((log) => (
                      <div key={log.id} className="text-xs border border-slate-100 rounded px-2 py-1.5">
                        <div className="text-slate-800">{log.summary}</div>
                        <div className="text-slate-500 mt-0.5">
                          {log.actorRole} · {formatDate(log.createdAt)}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100">
                {qrDataUrl && (
                  <Button type="button" variant="outline" onClick={printQr}>
                    <Printer className="h-4 w-4 mr-1.5" /> Print QR
                  </Button>
                )}
                {(detail.status === 'active' || detail.status === 'suspended') && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busyId === detail.id}
                    onClick={() => void handleToggleStatus(detail)}
                  >
                    {detail.status === 'active' ? 'Suspend Batch' : 'Reactivate Batch'}
                  </Button>
                )}
                {detail.status === 'active' && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busyId === detail.id}
                    onClick={() => void handleRevoke(detail)}
                  >
                    Revoke Common QR
                  </Button>
                )}
                <Button type="button" onClick={() => setDetail(null)}>Close</Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
