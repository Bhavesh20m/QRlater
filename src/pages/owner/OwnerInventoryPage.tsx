import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowRightLeft,
  Download,
  Eye,
  Globe,
  Plus,
  QrCode,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { Button } from '../../components/ui/button.tsx';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../components/ui/dialog.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Label } from '../../components/ui/label.tsx';
import { CardQrNfcModal } from '../../components/CardQrNfcModal.tsx';
import { DraftStatusBanner } from '../../components/DraftStatusBanner.tsx';
import {
  downloadBlob,
  generateSelectedCardsCsvBlob,
} from '../../lib/bulkPrintExport.ts';
import {
  archiveCardsByOwner,
  assignOrTransferCards,
  createCommonQrBatchForAssignment,
  bulkUpdateCardsDestination,
  createSingleOrBulkCards,
  deleteCardsByOwner,
  importCsvCards,
  updateCardByOwner,
} from '../../lib/platformService.ts';
import { useFormDraft } from '../../lib/useFormDraft.ts';
import {
  CSV_TEMPLATE_CONTENT,
  DESTINATION_CSV_TEMPLATE,
  buildDestinationMappingCsv,
  buildPermanentCardUrl,
  formatDateTime,
  generateBatchCardInputs,
  isValidCardTransition,
  parseAndValidateCardsCsv,
  parseAndValidateDestinationCsv,
  summarizeCardsForDeletion,
  type CsvParseResult,
} from '../../shared/validation.ts';
import {
  ALL_PROFILE_FIELDS,
  CARD_TYPE_LABELS,
  type AllowedDestinationMode,
  type CardActivationRecord,
  type CardAssignmentRecord,
  type CardRecord,
  type CardStatus,
  type CardType,
  type ProfileData,
  type ProfileFieldKey,
  type RetailerRecord,
} from '../../types/platform.ts';

interface OwnerInventoryPageProps {
  ownerUid: string;
  baseUrl: string;
  nfcInstructions: string;
  cards: CardRecord[];
  retailers: RetailerRecord[];
  assignments: CardAssignmentRecord[];
  activations: CardActivationRecord[];
  onRefresh: () => Promise<void>;
}

const ALL_STATUSES: CardStatus[] = [
  'Created',
  'Available',
  'Assigned',
  'Activated',
  'Change Requested',
  'Suspended',
  'Archived',
];

function extractTimestampMs(val: unknown): number | null {
  if (!val) return null;
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof val === 'object') {
    const obj = val as { toDate?: () => Date; seconds?: number };
    if (typeof obj.toDate === 'function') {
      return obj.toDate().getTime();
    }
    if (typeof obj.seconds === 'number') {
      return obj.seconds * 1000;
    }
  }
  return null;
}

export function OwnerInventoryPage({
  ownerUid,
  baseUrl,
  nfcInstructions,
  cards,
  retailers,
  assignments,
  activations,
  onRefresh,
}: OwnerInventoryPageProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [retailerFilter, setRetailerFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [activationFilter, setActivationFilter] = useState<'all' | 'activated' | 'unactivated'>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [pageSize, setPageSize] = useState<number>(50);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Modals
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [showArchiveModal, setShowArchiveModal] = useState(false);
  const [showBulkDestModal, setShowBulkDestModal] = useState(false);
  const [detailCard, setDetailCard] = useState<CardRecord | null>(null);
  const [qrCard, setQrCard] = useState<CardRecord | null>(null);
  const [commonQrBatch, setCommonQrBatch] = useState<{
    batchCode: string;
    retailerName: string;
    totalCards: number;
    token: string;
    url: string;
  } | null>(null);
  const [commonQrDataUrl, setCommonQrDataUrl] = useState<string | null>(null);
  const [deleteTargetCards, setDeleteTargetCards] = useState<CardRecord[] | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Bulk destination / progress state
  const [bulkDestTab, setBulkDestTab] = useState<'uniform' | 'csv'>('uniform');
  const [bulkUniformMode, setBulkUniformMode] = useState<AllowedDestinationMode>('direct_url');
  const [bulkUniformDirectUrl, setBulkUniformDirectUrl] = useState('');
  const [bulkUniformBusinessName, setBulkUniformBusinessName] = useState('');
  const [bulkUniformDisplayName, setBulkUniformDisplayName] = useState('');
  const [bulkUniformGoogleUrl, setBulkUniformGoogleUrl] = useState('');
  const [bulkUniformWebsite, setBulkUniformWebsite] = useState('');
  const [bulkDestConfirmOverwrite, setBulkDestConfirmOverwrite] = useState(false);
  const [destCsvText, setDestCsvText] = useState('');
  const [destCsvPreview, setDestCsvPreview] = useState<ReturnType<typeof parseAndValidateDestinationCsv> | null>(null);
  const [createProgress, setCreateProgress] = useState<{ done: number; total: number } | null>(null);

  // Single / Bulk Create draft state
  const initialCreateDraft = {
    createCount: 1,
    createName: 'Enterprise NFC Card',
    createCodePrefix: 'NFC',
    createSingleCode: '',
    createType: 'standard_nfc' as CardType,
    createStatus: 'Available' as 'Created' | 'Available',
    createModes: ['direct_url', 'digital_profile', 'ai_review'] as AllowedDestinationMode[],
  };
  const createDraft = useFormDraft({
    uid: ownerUid,
    formId: 'owner-inventory-create',
    recordId: 'new',
    initialData: initialCreateDraft,
    enabled: showCreateModal,
  });
  const {
    createCount,
    createName,
    createCodePrefix,
    createSingleCode,
    createType,
    createStatus,
    createModes,
  } = createDraft.data;

  // CSV Import draft state
  const csvDraft = useFormDraft<{ csvText: string }>({
    uid: ownerUid,
    formId: 'owner-inventory-csv-import',
    recordId: 'batch',
    initialData: { csvText: '' },
    enabled: showImportModal,
  });
  const csvText = csvDraft.data.csvText;
  const [csvPreview, setCsvPreview] = useState<CsvParseResult | null>(null);

  // Assign / Transfer draft state
  const initialAssignDraft = {
    assignTargetRetailerId: '',
    assignNote: '',
    resetActivatedDest: false,
    confirmActivatedTransfer: false,
  };
  const assignDraft = useFormDraft({
    uid: ownerUid,
    formId: 'owner-inventory-assign',
    recordId: 'batch',
    initialData: initialAssignDraft,
    enabled: showAssignModal,
  });
  const {
    assignTargetRetailerId,
    assignNote,
    resetActivatedDest,
    confirmActivatedTransfer,
  } = assignDraft.data;

  // Edit Card Details draft state
  const initialEditCardDraft = {
    editName: detailCard?.name || '',
    editStatus: (detailCard?.status || 'Available') as CardStatus,
    editModes: (detailCard?.allowedModes || ['direct_url', 'digital_profile']) as AllowedDestinationMode[],
    editFields: (detailCard?.allowedProfileFields || ALL_PROFILE_FIELDS.map((f) => f.key)) as ProfileFieldKey[],
    editDestType: (detailCard?.destinationType || 'none') as 'none' | 'direct_url' | 'digital_profile' | 'ai_review',
    editDirectUrl: detailCard?.directUrl || '',
    editProfile: (detailCard?.profileData || {}) as ProfileData,
  };
  const editCardDraft = useFormDraft({
    uid: ownerUid,
    formId: 'owner-inventory-edit-card',
    recordId: detailCard?.id || 'none',
    initialData: initialEditCardDraft,
    serverUpdatedAt: detailCard?.updatedAt,
    enabled: Boolean(detailCard),
  });
  const {
    editName,
    editStatus,
    editModes,
    editFields,
    editDestType,
    editDirectUrl,
    editProfile,
  } = editCardDraft.data;

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const filteredCards = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const fromMs = dateFrom ? new Date(`${dateFrom}T00:00:00`).getTime() : null;
    const toMs = dateTo ? new Date(`${dateTo}T23:59:59.999`).getTime() : null;

    return cards.filter((c) => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (retailerFilter === 'unassigned' && c.assignedRetailerId) return false;
      if (retailerFilter !== 'all' && retailerFilter !== 'unassigned' && c.assignedRetailerId !== retailerFilter) {
        return false;
      }

      const isActivated =
        c.status === 'Activated' || c.status === 'Change Requested' || Boolean(c.activatedAt);
      if (activationFilter === 'activated' && !isActivated) return false;
      if (activationFilter === 'unactivated' && isActivated) return false;

      if (fromMs !== null || toMs !== null) {
        const createdMs = extractTimestampMs(c.createdAt);
        if (createdMs === null) return false;
        if (fromMs !== null && createdMs < fromMs) return false;
        if (toMs !== null && createdMs > toMs) return false;
      }

      if (q) {
        const matches =
          c.cardCode.toLowerCase().includes(q) ||
          c.name.toLowerCase().includes(q) ||
          c.slug.toLowerCase().includes(q) ||
          (c.assignedRetailerName || '').toLowerCase().includes(q) ||
          (c.customerName || '').toLowerCase().includes(q);
        if (!matches) return false;
      }
      return true;
    });
  }, [
    activationFilter,
    cards,
    dateFrom,
    dateTo,
    retailerFilter,
    searchTerm,
    statusFilter,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredCards.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const pagedCards = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredCards.slice(start, start + pageSize);
  }, [filteredCards, pageSize, safePage]);

  const activeRetailers = useMemo(() => retailers.filter((r) => r.status === 'active' && Boolean(r.uid)), [retailers]);

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedCards = useMemo(() => cards.filter((c) => selectedIdSet.has(c.id)), [cards, selectedIdSet]);
  const selectedCardsByCode = useMemo(() => {
    const m = new Map<string, CardRecord>();
    for (const c of selectedCards) m.set(c.cardCode.toUpperCase(), c);
    return m;
  }, [selectedCards]);

  const hasActivatedSelected = selectedCards.some(
    (c) => c.status === 'Activated' || c.status === 'Change Requested'
  );
  const selectedOverwriteCount = useMemo(
    () => selectedCards.filter((c) => c.destinationType !== 'none').length,
    [selectedCards]
  );
  const archiveEligibleSelected = useMemo(
    () =>
      selectedCards.filter(
        (c) => isValidCardTransition(c.status, 'Archived') && c.status !== 'Archived'
      ),
    [selectedCards]
  );

  const hasAnyFilter =
    Boolean(searchTerm.trim()) ||
    statusFilter !== 'all' ||
    retailerFilter !== 'all' ||
    activationFilter !== 'all' ||
    Boolean(dateFrom) ||
    Boolean(dateTo);

  const clearAllFilters = () => {
    setSearchTerm('');
    setStatusFilter('all');
    setRetailerFilter('all');
    setActivationFilter('all');
    setDateFrom('');
    setDateTo('');
    setCurrentPage(1);
  };

  const toggleCurrentPageSelection = (checked: boolean) => {
    const pageIds = pagedCards.map((c) => c.id);
    if (checked) {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...pageIds])));
    } else {
      const pageSet = new Set(pageIds);
      setSelectedIds((prev) => prev.filter((id) => !pageSet.has(id)));
    }
  };

  const selectAllMatchingFilters = () => {
    setSelectedIds((prev) =>
      Array.from(new Set([...prev, ...filteredCards.map((c) => c.id)]))
    );
  };

  const openDetailModal = (card: CardRecord) => {
    setDetailCard(card);
    setErrorMsg(null);
  };

  const openDeleteConfirm = (targets: CardRecord[]) => {
    if (targets.length === 0) return;
    setDeleteError(null);
    setSuccessMsg(null);
    setDeleteTargetCards(targets);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTargetCards || deleteTargetCards.length === 0) return;
    setBusy(true);
    setDeleteError(null);
    try {
      const targets = deleteTargetCards;
      const deletedIds = new Set(targets.map((c) => c.id));
      await deleteCardsByOwner(ownerUid, targets);
      await onRefresh();
      setSelectedIds((prev) => prev.filter((id) => !deletedIds.has(id)));
      if (detailCard && deletedIds.has(detailCard.id)) {
        setDetailCard(null);
      }
      setDeleteTargetCards(null);
      setSuccessMsg(
        targets.length === 1
          ? `Deleted card ${targets[0].cardCode} from inventory.`
          : `Deleted ${targets.length} cards from inventory.`
      );
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Unable to delete card(s).');
    } finally {
      setBusy(false);
    }
  };

  const deleteSummary = useMemo(
    () => (deleteTargetCards ? summarizeCardsForDeletion(deleteTargetCards) : null),
    [deleteTargetCards]
  );

  const handleCreateCards = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setCreateProgress(null);
    try {
      const count = Math.max(1, Math.min(1000, Math.floor(Number(createCount) || 1)));
      const existingCodes = new Set(cards.map((c) => c.cardCode.toUpperCase()));
      const existingSlugs = new Set(cards.map((c) => c.slug));

      const batchInputs = generateBatchCardInputs({
        count,
        baseName: createName.trim() || 'Enterprise NFC Card',
        codePrefix: createCodePrefix.trim().toUpperCase() || 'NFC',
        singleCustomCode: count === 1 ? createSingleCode.trim() : undefined,
        cardType: createType,
        allowedModes: createModes.length > 0 ? createModes : ['direct_url'],
        status: createStatus,
        existingCardCodes: existingCodes,
        existingSlugs,
      });

      setCreateProgress({ done: 0, total: batchInputs.length });
      await createSingleOrBulkCards({
        ownerUid,
        cards: batchInputs,
        onProgress: (done, total) => setCreateProgress({ done, total }),
      });
      createDraft.clearDraft();
      await onRefresh();
      setShowCreateModal(false);
      setSuccessMsg(`Created ${batchInputs.length} card${batchInputs.length > 1 ? 's' : ''} in inventory.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to create cards.');
    } finally {
      setBusy(false);
      setCreateProgress(null);
    }
  };

  const handlePreviewCsv = (text: string) => {
    const existingCodes = new Set(cards.map((c) => c.cardCode.toUpperCase()));
    const existingSlugs = new Set(cards.map((c) => c.slug));
    const parsed = parseAndValidateCardsCsv(text, existingCodes, existingSlugs, 1000);
    setCsvPreview(parsed);
  };

  const handleCommitCsvImport = async () => {
    if (!csvPreview || csvPreview.validRows.length === 0) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await importCsvCards({ ownerUid, rows: csvPreview.validRows });
      csvDraft.clearDraft();
      await onRefresh();
      setShowImportModal(false);
      setCsvPreview(null);
      setSuccessMsg(`Successfully imported ${csvPreview.validRows.length} unique cards.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'CSV import failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleAssignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedCards.length === 0) return;
    if (hasActivatedSelected && !confirmActivatedTransfer) {
      setErrorMsg('Please confirm the explicit activated card reassignment acknowledgement.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const target =
        assignTargetRetailerId === '__revoke__'
          ? null
          : activeRetailers.find((r) => r.id === assignTargetRetailerId) || null;
      if (assignTargetRetailerId !== '__revoke__' && !target) {
        throw new Error('Select an active retailer or choose Revoke Assignment.');
      }
      await assignOrTransferCards({
        ownerUid,
        cards: selectedCards,
        targetRetailer: target,
        resetActivatedDestination: resetActivatedDest,
        note: assignNote,
      });
      assignDraft.clearDraft();
      await onRefresh();
      setShowAssignModal(false);
      setSelectedIds([]);
      if (target) {
        try {
          const activeRetailer = activeRetailers.find((r) => r.id === target.id) || target;
          const { batch, commonQrToken, commonQrUrl } = await createCommonQrBatchForAssignment({
            ownerUid,
            retailer: activeRetailer,
            cards: selectedCards,
            baseUrl,
          });
          setCommonQrBatch({
            batchCode: batch.batchCode,
            retailerName: target.name,
            totalCards: selectedCards.length,
            token: commonQrToken,
            url: commonQrUrl,
          });
          // generate QR data url
          const QRCode = (await import('qrcode')).default;
          const dataUrl = await QRCode.toDataURL(commonQrToken, { width: 320, margin: 2 });
          setCommonQrDataUrl(dataUrl);
          setSuccessMsg(
            `Assigned ${selectedCards.length} card(s) to ${target.name}. Common QR batch ${batch.batchCode} created.`
          );
        } catch (err) {
          setSuccessMsg(
            `Assigned ${selectedCards.length} card(s) to ${target.name}. (Common QR generation failed: ${
              err instanceof Error ? err.message : 'unknown'
            })`
          );
        }
      } else {
        setSuccessMsg(`Revoked assignment for ${selectedCards.length} card(s).`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Assignment/transfer failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCardEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailCard) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await updateCardByOwner({
        ownerUid,
        card: detailCard,
        name: editName,
        status: editStatus,
        allowedModes: editModes.length > 0 ? editModes : ['direct_url'],
        allowedProfileFields: editFields,
        destinationType: editDestType,
        directUrl: editDirectUrl,
        profileData: editProfile,
      });
      editCardDraft.clearDraft();
      await onRefresh();
      setDetailCard(null);
      setSuccessMsg(`Updated card ${detailCard.cardCode}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update card.');
    } finally {
      setBusy(false);
    }
  };

  const exportInventoryCsv = () => {
    const header = 'cardCode,slug,name,cardType,status,assignedRetailer,customerName,destinationType,directUrl,permanentUrl';
    const rows = filteredCards.map((c) =>
      [
        c.cardCode,
        c.slug,
        `"${c.name.replace(/"/g, '""')}"`,
        c.cardType,
        c.status,
        `"${(c.assignedRetailerName || '').replace(/"/g, '""')}"`,
        `"${(c.customerName || '').replace(/"/g, '""')}"`,
        c.destinationType,
        `"${(c.directUrl || '').replace(/"/g, '""')}"`,
        buildPermanentCardUrl(baseUrl, c.slug),
      ].join(',')
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `qrlater-inventory-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadCsvTemplate = () => {
    const blob = new Blob([CSV_TEMPLATE_CONTENT], { type: 'text/csv;charset=utf-8' });
    downloadBlob(blob, 'qrlater-card-import-template.csv');
  };

  const handleExportSelectedCsv = () => {
    if (selectedCards.length === 0) return;
    downloadBlob(
      generateSelectedCardsCsvBlob(selectedCards, baseUrl),
      `qrlater-selected-${selectedCards.length}-cards-${new Date().toISOString().slice(0, 10)}.csv`
    );
    setSuccessMsg(`Exported ${selectedCards.length} selected card(s) to CSV.`);
  };

  const handleConfirmBulkArchive = async () => {
    if (selectedCards.length === 0) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const archivedCount = await archiveCardsByOwner({ ownerUid, cards: selectedCards });
      await onRefresh();
      setShowArchiveModal(false);
      setSelectedIds([]);
      setSuccessMsg(`Archived ${archivedCount} eligible selected card(s).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to archive selected cards.');
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewDestCsv = (txt: string) => {
    const parsed = parseAndValidateDestinationCsv(txt, selectedCardsByCode, 1000);
    setDestCsvPreview(parsed);
  };

  const handleApplyBulkDestination = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedCards.length === 0) return;
    setErrorMsg(null);

    if (bulkDestTab === 'uniform') {
      if (selectedOverwriteCount > 0 && !bulkDestConfirmOverwrite) {
        setErrorMsg('Please confirm overwriting existing configured destinations.');
        return;
      }
      setBusy(true);
      try {
        const count = await bulkUpdateCardsDestination({
          ownerUid,
          updates: selectedCards.map((card) => ({
            card,
            destinationType: bulkUniformMode,
            directUrl: bulkUniformDirectUrl.trim(),
            profileData: {
              ...(bulkUniformBusinessName.trim() ? { businessName: bulkUniformBusinessName.trim() } : {}),
              ...(bulkUniformDisplayName.trim() ? { displayName: bulkUniformDisplayName.trim() } : {}),
              ...(bulkUniformGoogleUrl.trim() ? { googleReview: bulkUniformGoogleUrl.trim() } : {}),
              ...(bulkUniformWebsite.trim() ? { website: bulkUniformWebsite.trim() } : {}),
            },
          })),
          note: `Bulk uniform destination update (${bulkUniformMode})`,
        });
        await onRefresh();
        setShowBulkDestModal(false);
        setBulkDestConfirmOverwrite(false);
        setSuccessMsg(`Updated destination for ${count} selected card(s).`);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Bulk destination update failed.');
      } finally {
        setBusy(false);
      }
      return;
    }

    if (!destCsvPreview || destCsvPreview.validRows.length === 0) {
      setErrorMsg('Validate a destination CSV first.');
      return;
    }
    if (destCsvPreview.overwriteCount > 0 && !bulkDestConfirmOverwrite) {
      setErrorMsg('Please confirm overwriting existing destinations shown in the CSV preview.');
      return;
    }

    setBusy(true);
    try {
      const updates = destCsvPreview.validRows
        .map((r) => {
          const card = selectedCardsByCode.get(r.cardCode.toUpperCase());
          if (!card) return null;
          return {
            card,
            destinationType: r.destinationType,
            directUrl: r.directUrl,
            profileData: {
              ...(r.businessName ? { businessName: r.businessName } : {}),
              ...(r.displayName ? { displayName: r.displayName } : {}),
              ...(r.googleReviewUrl ? { googleReview: r.googleReviewUrl } : {}),
              ...(r.website ? { website: r.website } : {}),
            },
          };
        })
        .filter((u): u is NonNullable<typeof u> => Boolean(u));

      const updatedCount = await bulkUpdateCardsDestination({
        ownerUid,
        updates,
        note: `Bulk destination CSV import (${updates.length} cards)`,
      });
      await onRefresh();
      setShowBulkDestModal(false);
      setDestCsvPreview(null);
      setBulkDestConfirmOverwrite(false);
      setSuccessMsg(`Updated destinations from CSV for ${updatedCount} selected card(s).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'CSV destination import failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="type-page-title">Card Inventory Management</h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Create up to 1,000 cards per batch, filter across your catalog, configure destinations, and assign to retailers.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={exportInventoryCsv}>
            <Download className="h-4 w-4 mr-1.5" />
            Export Filtered CSV
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setErrorMsg(null);
              setShowImportModal(true);
            }}
          >
            <Upload className="h-4 w-4 mr-1.5" />
            CSV Bulk Import
          </Button>
          <Button
            size="sm"
            className="bg-indigo-600 hover:bg-indigo-700 text-white"
            onClick={() => {
              setErrorMsg(null);
              setShowCreateModal(true);
            }}
          >
            <Plus className="h-4 w-4 mr-1.5" />
            Create Card(s)
          </Button>
        </div>
      </div>

      {errorMsg && (
        <div role="alert" className="animate-fade-slide rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 whitespace-pre-line">
          {errorMsg}
        </div>
      )}

      {successMsg && (
        <div className="animate-fade-slide rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {successMsg}
        </div>
      )}

      {/* Multi-Criteria Search, Filters & Selection Controls */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
          <div className="relative md:col-span-4">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                setCurrentPage(1);
              }}
              placeholder="Search Card ID, name, slug, batch, retailer…"
              className="pl-9 h-9 text-sm"
            />
          </div>

          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setCurrentPage(1);
            }}
            className="md:col-span-2 h-9 rounded-lg border border-slate-200 px-3 text-xs bg-white"
          >
            <option value="all">All Card Statuses</option>
            {ALL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by retailer"
            value={retailerFilter}
            onChange={(e) => {
              setRetailerFilter(e.target.value);
              setCurrentPage(1);
            }}
            className="md:col-span-2 h-9 rounded-lg border border-slate-200 px-3 text-xs bg-white"
          >
            <option value="all">All Retailers</option>
            <option value="unassigned">Unassigned Only</option>
            {retailers.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by activation status"
            value={activationFilter}
            onChange={(e) => {
              setActivationFilter(e.target.value as 'all' | 'activated' | 'unactivated');
              setCurrentPage(1);
            }}
            className="md:col-span-2 h-9 rounded-lg border border-slate-200 px-3 text-xs bg-white"
          >
              <option value="all">Activation: All</option>
            <option value="activated">Activated Only</option>
            <option value="unactivated">Not Activated</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-2">

            <div className="flex items-center gap-1.5 text-xs text-slate-500">
              <span>Created:</span>
              <input
                type="date"
                aria-label="Created from date"
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value);
                  setCurrentPage(1);
                }}
                className="h-8 rounded-lg border border-slate-200 px-2 text-xs bg-white text-slate-700"
              />
              <span>–</span>
              <input
                type="date"
                aria-label="Created to date"
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value);
                  setCurrentPage(1);
                }}
                className="h-8 rounded-lg border border-slate-200 px-2 text-xs bg-white text-slate-700"
              />
            </div>

            {hasAnyFilter && (
              <Button type="button" size="sm" variant="ghost" onClick={clearAllFilters} className="h-8 text-xs">
                Reset Filters
              </Button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-600 tabular-nums">
              {filteredCards.length} matching · <strong>{selectedIds.length}</strong> selected
            </span>
            {filteredCards.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 text-xs"
                onClick={selectAllMatchingFilters}
              >
                Select All Matching ({filteredCards.length})
              </Button>
            )}
            {selectedIds.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 text-xs"
                onClick={() => setSelectedIds([])}
              >
                Clear Selection
              </Button>
            )}
          </div>
        </div>

        {/* Strictly-Scoped Bulk Actions Toolbar */}
        {selectedCards.length > 0 && (
          <div className="animate-toolbar-in pt-3 border-t border-slate-200 flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-indigo-800 mr-1 tabular-nums">
              Bulk Actions ({selectedCards.length} selected):
            </span>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={handleExportSelectedCsv}>
              <Download className="h-3.5 w-3.5 mr-1.5" />
              Export Selected
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setErrorMsg(null);
                setShowAssignModal(true);
              }}
            >
              <ArrowRightLeft className="h-3.5 w-3.5 mr-1.5" />
              Assign / Transfer
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setErrorMsg(null);
                setBulkDestConfirmOverwrite(false);
                setShowBulkDestModal(true);
              }}
            >
              <Globe className="h-3.5 w-3.5 mr-1.5" />
              Set Destinations / CSV
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || archiveEligibleSelected.length === 0}
              onClick={() => {
                setErrorMsg(null);
                setShowArchiveModal(true);
              }}
            >
              <Archive className="h-3.5 w-3.5 mr-1.5" />
              Archive ({archiveEligibleSelected.length})
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={() => openDeleteConfirm(selectedCards)}
            >
              <Trash2 className="h-3.5 w-3.5 mr-1.5" />
              Delete ({selectedCards.length})
            </Button>
          </div>
        )}
      </div>

      {/* Inventory Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3 w-10">
                  <input
                    type="checkbox"
                    aria-label="Select all cards on current page"
                    checked={
                      pagedCards.length > 0 &&
                      pagedCards.every((c) => selectedIdSet.has(c.id))
                    }
                    onChange={(e) => toggleCurrentPageSelection(e.target.checked)}
                  />
                </th>
                <th className="px-4 py-3">Card ID &amp; Name</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Assigned Retailer</th>
                <th className="px-4 py-3">Customer / Destination</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pagedCards.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    No cards match the current filters.
                  </td>
                </tr>
              ) : (
                pagedCards.map((c, rowIndex) => (
                  <tr
                    key={c.id}
                    className={`animate-row-in ${
                      selectedIdSet.has(c.id) ? 'bg-indigo-50/40' : 'hover:bg-slate-50/70'
                    }`}
                    style={{ animationDelay: `${Math.min(rowIndex, 12) * 20}ms` }}
                  >
                    <td className="px-4 py-3">
                      <input
                        type="checkbox"
                        aria-label={`Select ${c.cardCode}`}
                        checked={selectedIdSet.has(c.id)}
                        onChange={(e) =>
                          setSelectedIds((prev) =>
                            e.target.checked
                              ? Array.from(new Set([...prev, c.id]))
                              : prev.filter((x) => x !== c.id)
                          )
                        }
                      />
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-mono font-semibold text-slate-900">{c.cardCode}</div>
                      <div className="text-xs text-slate-600">{c.name}</div>
                      <div className="text-[11px] text-slate-400">
                        {CARD_TYPE_LABELS[c.cardType]} · <span className="font-mono">/c/{c.slug}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`text-xs font-semibold px-2 py-0.5 rounded ${
                          c.status === 'Activated'
                            ? 'bg-emerald-50 text-emerald-700'
                            : c.status === 'Assigned'
                              ? 'bg-indigo-50 text-indigo-700'
                              : c.status === 'Change Requested'
                                ? 'bg-amber-50 text-amber-800'
                                : c.status === 'Suspended'
                                  ? 'bg-rose-50 text-rose-700'
                                  : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {c.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      {c.assignedRetailerName || <span className="text-slate-400">Unassigned</span>}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {c.customerName && <div className="font-medium text-slate-900">{c.customerName}</div>}
                      <div className="font-mono text-slate-500 truncate max-w-[200px]">
                        {c.destinationType === 'direct_url'
                          ? c.directUrl
                          : c.destinationType === 'digital_profile'
                            ? 'Digital Profile'
                            : c.destinationType === 'ai_review'
                              ? 'AI Review Experience'
                              : 'Not Configured'}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <Button size="sm" variant="outline" onClick={() => setQrCard(c)}>
                          <QrCode className="h-3.5 w-3.5 mr-1" />
                          QR / NFC
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => openDetailModal(c)}>
                          <Eye className="h-3.5 w-3.5 mr-1" />
                          Manage
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={`Delete ${c.cardCode}`}
                          className="text-rose-600 border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                          onClick={() => openDeleteConfirm([c])}
                        >
                          <Trash2 className="h-3.5 w-3.5 mr-1" />
                          Delete
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Multi-page Pagination Footer */}
        <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
          <div className="flex items-center gap-3">
            <span className="tabular-nums">
              Showing {filteredCards.length === 0 ? 0 : (safePage - 1) * pageSize + 1}–
              {Math.min(safePage * pageSize, filteredCards.length)} of {filteredCards.length} cards
            </span>
            <select
              aria-label="Rows per page"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value) || 50);
                setCurrentPage(1);
              }}
              className="h-7 rounded border border-slate-200 px-2 bg-white text-xs"
            >
              <option value={25}>25 / page</option>
              <option value={50}>50 / page</option>
              <option value={100}>100 / page</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <span className="tabular-nums">
              Page {safePage} of {totalPages}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={safePage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={safePage >= totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
            >
              Next
            </Button>
          </div>
        </div>
      </div>

      {/* Create Single or Bulk Cards Modal (1 - 1,000) */}
      <Dialog open={showCreateModal} onOpenChange={(v) => !v && !busy && setShowCreateModal(false)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Create Single or Bulk Cards (1–1,000)</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreateCards} className="space-y-4 mt-2">
            <DraftStatusBanner
              saveStatus={createDraft.saveStatus}
              hasRestoredDraft={createDraft.hasRestoredDraft}
              restoredAt={createDraft.restoredAt}
              onDiscard={() => createDraft.discardDraft(initialCreateDraft)}
            />
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="cr-count">Quantity (1–1,000)</Label>
                  <Input
                    id="cr-count"
                    type="number"
                    min={1}
                    max={1000}
                    value={createCount}
                    onChange={(e) =>
                      createDraft.setDraftData((p) => ({ ...p, createCount: Number(e.target.value) }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="cr-type">Card Type</Label>
                  <select
                    id="cr-type"
                    value={createType}
                    onChange={(e) =>
                      createDraft.setDraftData((p) => ({ ...p, createType: e.target.value as CardType }))
                    }
                    className="w-full h-10 rounded-lg border border-slate-200 px-3 text-sm bg-white"
                  >
                    {Object.entries(CARD_TYPE_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {[1, 10, 50, 100, 250, 500, 1000].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => createDraft.setDraftData((p) => ({ ...p, createCount: preset }))}
                    className={`px-2.5 py-1 rounded-md text-xs font-mono border transition-colors ${
                      Number(createCount) === preset
                        ? 'bg-indigo-50 border-indigo-600 text-indigo-800 font-semibold'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="cr-name">Card Name / Series Label *</Label>
                <Input
                  id="cr-name"
                  value={createName}
                  onChange={(e) => createDraft.setDraftData((p) => ({ ...p, createName: e.target.value }))}
                  required
                />
              </div>
              {createCount === 1 ? (
                <div className="space-y-1.5">
                  <Label htmlFor="cr-single-code">Custom Card ID (Optional)</Label>
                  <Input
                    id="cr-single-code"
                    value={createSingleCode}
                    onChange={(e) =>
                      createDraft.setDraftData((p) => ({ ...p, createSingleCode: e.target.value }))
                    }
                    placeholder="Auto-generated if blank"
                  />
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="cr-prefix">Card ID Prefix</Label>
                  <Input
                    id="cr-prefix"
                    value={createCodePrefix}
                    onChange={(e) =>
                      createDraft.setDraftData((p) => ({ ...p, createCodePrefix: e.target.value }))
                    }
                    placeholder="NFC"
                  />
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Initial Status</Label>
                <select
                  value={createStatus}
                  onChange={(e) =>
                    createDraft.setDraftData((p) => ({
                      ...p,
                      createStatus: e.target.value as 'Created' | 'Available',
                    }))
                  }
                  className="w-full h-10 rounded-lg border border-slate-200 px-3 text-sm bg-white"
                >
                  <option value="Available">Available</option>
                  <option value="Created">Created</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label>Allowed Modes</Label>
                <div className="flex flex-col gap-1 text-xs pt-1">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={createModes.includes('direct_url')}
                      onChange={(e) =>
                        createDraft.setDraftData((p) => ({
                          ...p,
                          createModes: e.target.checked
                            ? Array.from(new Set([...p.createModes, 'direct_url']))
                            : p.createModes.filter((x) => x !== 'direct_url'),
                        }))
                      }
                    />
                    Mode A: Direct URL
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={createModes.includes('digital_profile')}
                      onChange={(e) =>
                        createDraft.setDraftData((p) => ({
                          ...p,
                          createModes: e.target.checked
                            ? Array.from(new Set([...p.createModes, 'digital_profile']))
                            : p.createModes.filter((x) => x !== 'digital_profile'),
                        }))
                      }
                    />
                    Mode B: Digital Profile
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={createModes.includes('ai_review')}
                      onChange={(e) =>
                        createDraft.setDraftData((p) => ({
                          ...p,
                          createModes: e.target.checked
                            ? Array.from(new Set([...p.createModes, 'ai_review']))
                            : p.createModes.filter((x) => x !== 'ai_review'),
                        }))
                      }
                    />
                    Mode C: AI Review Experience
                  </label>
                </div>
              </div>
            </div>

            {createProgress && (
              <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-3 space-y-1.5 text-xs text-indigo-900">
                <div className="flex justify-between font-medium">
                  <span>Creating unique cards…</span>
                  <span className="font-mono tabular-nums">
                    {createProgress.done} / {createProgress.total}
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-indigo-200 overflow-hidden">
                  <div
                    className="h-full bg-indigo-600 transition-all"
                    style={{
                      width: `${
                        createProgress.total > 0
                          ? Math.round((createProgress.done / createProgress.total) * 100)
                          : 0
                      }%`,
                    }}
                  />
                </div>
              </div>
            )}

            {errorMsg && <div className="text-xs text-rose-700 bg-rose-50 p-2 rounded">{errorMsg}</div>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={() => setShowCreateModal(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy} className="bg-indigo-600 hover:bg-indigo-700 text-white">
                {busy ? 'Creating…' : `Create ${createCount} Card(s)`}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* CSV Bulk Import Modal (Up to 1,000 rows) */}
      <Dialog open={showImportModal} onOpenChange={(v) => !v && setShowImportModal(false)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Bulk Import Cards via CSV (Up to 1,000 Rows)</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 mt-2">
            <DraftStatusBanner
              saveStatus={csvDraft.saveStatus}
              hasRestoredDraft={csvDraft.hasRestoredDraft}
              restoredAt={csvDraft.restoredAt}
              onDiscard={() => {
                csvDraft.discardDraft({ csvText: '' });
                setCsvPreview(null);
              }}
            />

            <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg p-3">
              <div className="text-xs text-slate-600">
                Upload or paste CSV with columns <code className="font-mono">cardCode,name,cardType,slug,allowedModes,status</code>.
              </div>
              <Button type="button" size="sm" variant="outline" onClick={downloadCsvTemplate}>
                <Download className="h-3.5 w-3.5 mr-1.5" />
                Download Template
              </Button>
            </div>

            <div>
              <Label htmlFor="csv-file-upload" className="text-xs">
                Select CSV File
              </Label>
              <input
                id="csv-file-upload"
                type="file"
                accept=".csv,text/csv"
                className="mt-1 block w-full text-xs text-slate-600"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  f.text().then((txt) => {
                    csvDraft.setDraftData({ csvText: txt });
                    handlePreviewCsv(txt);
                  });
                }}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="csv-paste">Or Paste CSV Rows</Label>
              <textarea
                id="csv-paste"
                rows={6}
                value={csvText}
                onChange={(e) => csvDraft.setDraftData({ csvText: e.target.value })}
                placeholder={CSV_TEMPLATE_CONTENT}
                className="w-full rounded-lg border border-slate-200 p-3 font-mono text-xs"
              />
            </div>

            <div className="flex justify-between items-center">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!csvText.trim()}
                onClick={() => handlePreviewCsv(csvText)}
              >
                Validate &amp; Preview CSV
              </Button>
              {csvPreview && (
                <div className="text-xs font-medium">
                  <span className="text-emerald-700">{csvPreview.validRows.length} valid</span> ·{' '}
                  <span className="text-rose-700">{csvPreview.errors.length} errors</span> (of{' '}
                  {csvPreview.totalRows})
                </div>
              )}
            </div>

            {csvPreview && csvPreview.errors.length > 0 && (
              <div className="max-h-36 overflow-y-auto rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 space-y-1">
                {csvPreview.errors.slice(0, 50).map((err, idx) => (
                  <div key={idx}>
                    Row {err.rowNumber} ({err.cardCode || 'N/A'}): {err.reason}
                  </div>
                ))}
              </div>
            )}

            {csvPreview && csvPreview.validRows.length > 0 && (
              <div className="max-h-36 overflow-y-auto rounded-lg border border-slate-200 text-xs">
                <table className="w-full text-left">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="px-2.5 py-1.5">Card ID</th>
                      <th className="px-2.5 py-1.5">Name</th>
                      <th className="px-2.5 py-1.5">Type</th>
                      <th className="px-2.5 py-1.5">Slug</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {csvPreview.validRows.slice(0, 20).map((r) => (
                      <tr key={r.rowNumber}>
                        <td className="px-2.5 py-1.5 font-mono">{r.cardCode}</td>
                        <td className="px-2.5 py-1.5">{r.name}</td>
                        <td className="px-2.5 py-1.5">{r.cardType}</td>
                        <td className="px-2.5 py-1.5 font-mono text-slate-500">{r.slug}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {errorMsg && <div className="text-xs text-rose-700 bg-rose-50 p-2 rounded">{errorMsg}</div>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setShowImportModal(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                disabled={busy || !csvPreview || csvPreview.validRows.length === 0}
                className="bg-indigo-600 hover:bg-indigo-700 text-white"
                onClick={() => void handleCommitCsvImport()}
              >
                {busy ? 'Importing Batches…' : `Import ${csvPreview?.validRows.length || 0} Valid Cards`}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Assign / Transfer Modal */}
      <Dialog open={showAssignModal} onOpenChange={(v) => !v && setShowAssignModal(false)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Assign or Transfer {selectedCards.length} Card(s)</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleAssignSubmit} className="space-y-4 mt-2">
            <DraftStatusBanner
              saveStatus={assignDraft.saveStatus}
              hasRestoredDraft={assignDraft.hasRestoredDraft}
              restoredAt={assignDraft.restoredAt}
              onDiscard={() => assignDraft.discardDraft(initialAssignDraft)}
            />

            <div className="space-y-1.5">
              <Label htmlFor="asg-retailer">Target Active Retailer *</Label>
              <select
                id="asg-retailer"
                value={assignTargetRetailerId}
                onChange={(e) =>
                  assignDraft.setDraftData((p) => ({ ...p, assignTargetRetailerId: e.target.value }))
                }
                className="w-full h-10 rounded-lg border border-slate-200 px-3 text-sm bg-white"
                required
              >
                <option value="">Select target retailer…</option>
                {activeRetailers.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.email})
                  </option>
                ))}
                {!hasActivatedSelected && <option value="__revoke__">— Revoke back to Available —</option>}
              </select>
            </div>

            {hasActivatedSelected && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 space-y-2.5 text-xs text-amber-900">
                <div className="font-semibold">
                  Activated Card Reassignment Protection
                </div>
                <p>
                  One or more selected cards are already activated. Historical customer and assignment records are preserved automatically.
                </p>
                <label className="flex items-center gap-2 font-medium">
                  <input
                    type="checkbox"
                    checked={resetActivatedDest}
                    onChange={(e) =>
                      assignDraft.setDraftData((p) => ({ ...p, resetActivatedDest: e.target.checked }))
                    }
                  />
                  Reset activated destination &amp; revert to Assigned (leave unchecked to preserve live destination)
                </label>
                <label className="flex items-center gap-2 font-semibold text-amber-950">
                  <input
                    type="checkbox"
                    checked={confirmActivatedTransfer}
                    onChange={(e) =>
                      assignDraft.setDraftData((p) => ({
                        ...p,
                        confirmActivatedTransfer: e.target.checked,
                      }))
                    }
                    required
                  />
                  I explicitly confirm transferring these activated card(s)
                </label>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="asg-note">Assignment / Transfer Note</Label>
              <Input
                id="asg-note"
                value={assignNote}
                onChange={(e) => assignDraft.setDraftData((p) => ({ ...p, assignNote: e.target.value }))}
                placeholder="Batch allocation for West store"
              />
            </div>

            {errorMsg && <div className="text-xs text-rose-700 bg-rose-50 p-2 rounded">{errorMsg}</div>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setShowAssignModal(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy} className="bg-indigo-600 hover:bg-indigo-700 text-white">
                {busy ? 'Saving…' : 'Confirm Assignment / Transfer'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Common QR Batch Created Modal */}
      <Dialog open={Boolean(commonQrBatch)} onOpenChange={(v) => !v && setCommonQrBatch(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Common Retailer QR Created</DialogTitle>
          </DialogHeader>
          {commonQrBatch && (
            <div className="space-y-4 mt-2 text-sm">
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2">
                <div className="flex justify-between"><span className="text-slate-500">Batch ID:</span><span className="font-mono font-semibold">{commonQrBatch.batchCode}</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Retailer:</span><span className="font-semibold">{commonQrBatch.retailerName}</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Assigned Cards:</span><span className="font-semibold">{commonQrBatch.totalCards}</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Configured:</span><span>0</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Pending:</span><span>{commonQrBatch.totalCards}</span></div>
              </div>
              {commonQrDataUrl && (
                <div className="flex flex-col items-center gap-3">
                  <img src={commonQrDataUrl} alt="Common QR" className="w-48 h-48 border border-slate-200 rounded-lg" />
                  <p className="text-xs text-slate-500 text-center">Scan this Common QR in the Retailer portal to configure cards sequentially.</p>
                </div>
              )}
              <div className="flex justify-end gap-2">
                {commonQrDataUrl && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      const a = document.createElement('a');
                      a.href = commonQrDataUrl;
                      a.download = `common-qr-${commonQrBatch.batchCode}.png`;
                      a.click();
                    }}
                  >
                    Download QR
                  </Button>
                )}
                {commonQrDataUrl && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      const win = window.open('', '_blank');
                      if (!win || !commonQrBatch) return;
                      win.document.write(
                        `<html><head><title>Common QR ${commonQrBatch.batchCode}</title></head><body style="font-family:sans-serif;text-align:center;padding:40px"><h2>${commonQrBatch.retailerName}</h2><p>Batch ${commonQrBatch.batchCode} — ${commonQrBatch.totalCards} assigned cards</p><img src="${commonQrDataUrl}" style="width:320px;height:320px" /><p>Scan in the Retailer portal to configure cards one by one.</p></body></html>`
                      );
                      win.document.close();
                      win.focus();
                      win.print();
                    }}
                  >
                    Print QR
                  </Button>
                )}
                <Button type="button" onClick={() => setCommonQrBatch(null)}>Close</Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Card Details & Owner Direct Control Modal */}
      <Dialog open={Boolean(detailCard)} onOpenChange={(v) => !v && setDetailCard(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Manage Card — {detailCard?.cardCode}</DialogTitle>
          </DialogHeader>
          {detailCard && (
            <form onSubmit={handleSaveCardEdit} className="space-y-4 mt-2 text-sm">
              <DraftStatusBanner
                saveStatus={editCardDraft.saveStatus}
                hasRestoredDraft={editCardDraft.hasRestoredDraft}
                restoredAt={editCardDraft.restoredAt}
                hasServerConflict={editCardDraft.hasServerConflict}
                onDiscard={() => editCardDraft.discardDraft(initialEditCardDraft)}
                onApplyConflictDraft={editCardDraft.applyConflictingDraft}
                onKeepServerData={editCardDraft.keepServerData}
              />

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>Card Name</Label>
                  <Input
                    value={editName}
                    onChange={(e) => editCardDraft.setDraftData((p) => ({ ...p, editName: e.target.value }))}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label>Status</Label>
                  <select
                    value={editStatus}
                    onChange={(e) =>
                      editCardDraft.setDraftData((p) => ({
                        ...p,
                        editStatus: e.target.value as CardStatus,
                      }))
                    }
                    className="w-full h-10 rounded-lg border border-slate-200 px-3 text-sm bg-white"
                  >
                    {ALL_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-3">
                <div>
                  <div className="text-xs font-semibold text-slate-700 mb-1.5">Allowed Modes for Retailer</div>
                  <div className="flex flex-wrap gap-4 text-xs">
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={editModes.includes('direct_url')}
                        onChange={(e) =>
                          editCardDraft.setDraftData((p) => ({
                            ...p,
                            editModes: e.target.checked
                              ? Array.from(new Set([...p.editModes, 'direct_url']))
                              : p.editModes.filter((x) => x !== 'direct_url'),
                          }))
                        }
                      />
                      Direct URL
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={editModes.includes('digital_profile')}
                        onChange={(e) =>
                          editCardDraft.setDraftData((p) => ({
                            ...p,
                            editModes: e.target.checked
                              ? Array.from(new Set([...p.editModes, 'digital_profile']))
                              : p.editModes.filter((x) => x !== 'digital_profile'),
                          }))
                        }
                      />
                      Digital Profile
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={editModes.includes('ai_review')}
                        onChange={(e) =>
                          editCardDraft.setDraftData((p) => ({
                            ...p,
                            editModes: e.target.checked
                              ? Array.from(new Set([...p.editModes, 'ai_review']))
                              : p.editModes.filter((x) => x !== 'ai_review'),
                          }))
                        }
                      />
                      AI Review Experience
                    </label>
                  </div>
                </div>
                <div>
                  <div className="text-xs font-semibold text-slate-700 mb-1">Permanent Route</div>
                  <div className="font-mono text-xs text-indigo-700 break-all">
                    {buildPermanentCardUrl(baseUrl, detailCard.slug)}
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>Allowed Digital Profile Fields</Label>
                <div className="flex flex-wrap gap-2 text-xs">
                  {ALL_PROFILE_FIELDS.map((f) => (
                    <label key={f.key} className="inline-flex items-center gap-1 border border-slate-200 rounded px-2 py-1">
                      <input
                        type="checkbox"
                        checked={editFields.includes(f.key)}
                        onChange={(e) =>
                          editCardDraft.setDraftData((p) => ({
                            ...p,
                            editFields: e.target.checked
                              ? Array.from(new Set([...p.editFields, f.key]))
                              : p.editFields.filter((x) => x !== f.key),
                          }))
                        }
                      />
                      {f.label}
                    </label>
                  ))}
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 space-y-3">
                <Label>Owner Direct Destination Configuration</Label>
                <div className="flex flex-wrap gap-2">
                  {(['none', 'direct_url', 'digital_profile', 'ai_review'] as const).map((m) => (
                    <Button
                      key={m}
                      type="button"
                      size="sm"
                      variant={editDestType === m ? 'default' : 'outline'}
                      onClick={() => editCardDraft.setDraftData((p) => ({ ...p, editDestType: m }))}
                    >
                      {m === 'none'
                        ? 'Unconfigured'
                        : m === 'direct_url'
                          ? 'Direct URL'
                          : m === 'digital_profile'
                            ? 'Digital Profile'
                            : 'AI Review Experience'}
                    </Button>
                  ))}
                </div>

                {editDestType === 'direct_url' && (
                  <Input
                    type="url"
                    value={editDirectUrl}
                    onChange={(e) =>
                      editCardDraft.setDraftData((p) => ({ ...p, editDirectUrl: e.target.value }))
                    }
                    placeholder="https://example.com"
                  />
                )}

                {editDestType === 'digital_profile' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {ALL_PROFILE_FIELDS.filter((f) => editFields.includes(f.key)).map((f) => (
                      <Input
                        key={f.key}
                        value={editProfile[f.key] || ''}
                        onChange={(e) =>
                          editCardDraft.setDraftData((p) => ({
                            ...p,
                            editProfile: { ...p.editProfile, [f.key]: e.target.value },
                          }))
                        }
                        placeholder={f.label}
                      />
                    ))}
                  </div>
                )}

                {editDestType === 'ai_review' && (
                  <div className="space-y-2.5 rounded-xl border border-indigo-200 bg-indigo-50/40 p-3">
                    <div className="text-xs text-slate-700">
                      Same permanent QR/NFC link opens the 5-step AI Review Experience. Advanced prompts, languages, tags, and limits can be customized in the <strong>AI Reviews</strong> console tab.
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <Input
                        value={editProfile.businessName || ''}
                        onChange={(e) =>
                          editCardDraft.setDraftData((p) => ({
                            ...p,
                            editProfile: { ...p.editProfile, businessName: e.target.value },
                          }))
                        }
                        placeholder="Business Name (Fallback)"
                      />
                      <Input
                        type="url"
                        value={editProfile.avatarUrl || ''}
                        onChange={(e) =>
                          editCardDraft.setDraftData((p) => ({
                            ...p,
                            editProfile: { ...p.editProfile, avatarUrl: e.target.value },
                          }))
                        }
                        placeholder="Business Logo URL (Optional)"
                      />
                      <Input
                        type="url"
                        value={editProfile.googleReview || ''}
                        onChange={(e) =>
                          editCardDraft.setDraftData((p) => ({
                            ...p,
                            editProfile: { ...p.editProfile, googleReview: e.target.value },
                          }))
                        }
                        placeholder="Google Review URL (Optional)"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Card Assignment & Activation History */}
              <div className="pt-2 border-t border-slate-100 space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Card History (Assignments &amp; Activations)
                </div>
                <div className="max-h-36 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100 text-xs">
                  {activations
                    .filter((a) => a.cardId === detailCard.id)
                    .map((a) => (
                      <div key={a.id} className="px-3 py-2 flex justify-between">
                        <span>
                          <strong>Activated</strong> by {a.retailerName} for {a.customerName}
                        </span>
                        <span className="text-slate-400">{formatDateTime(a.activatedAt)}</span>
                      </div>
                    ))}
                  {assignments
                    .filter((as) => as.cardId === detailCard.id)
                    .map((as) => (
                      <div key={as.id} className="px-3 py-2 flex justify-between">
                        <span>
                          <strong className="capitalize">{as.actionType}</strong> →{' '}
                          {as.toRetailerName || 'Unassigned'} {as.note ? `(${as.note})` : ''}
                        </span>
                        <span className="text-slate-400">{formatDateTime(as.createdAt)}</span>
                      </div>
                    ))}
                  {activations.filter((a) => a.cardId === detailCard.id).length === 0 &&
                    assignments.filter((as) => as.cardId === detailCard.id).length === 0 && (
                      <div className="p-3 text-slate-500 text-center">No history events yet.</div>
                    )}
                </div>
              </div>

              {errorMsg && <div className="text-xs text-rose-700 bg-rose-50 p-2 rounded">{errorMsg}</div>}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => openDeleteConfirm([detailCard])}
                >
                  <Trash2 className="h-3.5 w-3.5 mr-1.5" />
                  Delete Card
                </Button>
                <div className="flex gap-2">
                  <Button type="button" variant="outline" onClick={() => setDetailCard(null)}>
                    Cancel
                  </Button>
                  <Button type="submit" disabled={busy} className="bg-indigo-600 hover:bg-indigo-700 text-white">
                    {busy ? 'Saving…' : 'Save Owner Changes'}
                  </Button>
                </div>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(deleteTargetCards && deleteTargetCards.length > 0)}
        onOpenChange={(v) => {
          if (!v && !busy) {
            setDeleteTargetCards(null);
            setDeleteError(null);
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-700">
              <Trash2 className="h-5 w-5" />
              {deleteTargetCards && deleteTargetCards.length > 1
                ? `Delete ${deleteTargetCards.length} Cards`
                : 'Delete Card'}
            </DialogTitle>
          </DialogHeader>
          {deleteTargetCards && deleteSummary && (
            <div className="space-y-4 mt-2">
              <p className="text-sm text-slate-600">
                This will permanently remove{' '}
                {deleteSummary.totalCount === 1
                  ? 'this card record and its permanent /c/:slug link'
                  : `${deleteSummary.totalCount} card records and their permanent /c/:slug links`}
                . This action cannot be undone.
              </p>

              {deleteSummary.hasActiveImpact && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 flex gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
                  <div>
                    <strong>Active / Assigned Card Warning:</strong> {deleteSummary.activeOrAssignedCount}{' '}
                    selected card(s) are currently Assigned or Activated. Deleting will immediately disable
                    their live QR/NFC destination and delete linked customer activation records.
                  </div>
                </div>
              )}

              <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100 text-xs">
                {deleteTargetCards.map((card) => (
                  <div key={card.id} className="px-3 py-2 flex items-center justify-between gap-2">
                    <div>
                      <span className="font-mono font-semibold text-slate-900">{card.cardCode}</span>
                      <span className="text-slate-500 ml-2">{card.name}</span>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-medium">
                      {card.status}
                    </span>
                  </div>
                ))}
              </div>

              {deleteError && (
                <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 p-2.5 rounded-lg">
                  {deleteError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setDeleteTargetCards(null);
                    setDeleteError(null);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => void handleConfirmDelete()}
                >
                  <Trash2 className="h-3.5 w-3.5 mr-1.5" />
                  {busy
                    ? 'Deleting…'
                    : deleteSummary.totalCount === 1
                      ? 'Confirm Delete'
                      : `Delete ${deleteSummary.totalCount} Cards`}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <CardQrNfcModal
        card={qrCard}
        baseUrl={baseUrl}
        nfcInstructions={nfcInstructions}
        open={Boolean(qrCard)}
        onClose={() => setQrCard(null)}
      />

      {/* Bulk Archive Eligible Cards Modal */}
      <Dialog open={showArchiveModal} onOpenChange={(v) => !v && !busy && setShowArchiveModal(false)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Archive Eligible Selected Cards</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 mt-2 text-sm">
            <p className="text-slate-600">
              <strong>{archiveEligibleSelected.length}</strong> of {selectedCards.length} selected card(s) are eligible to archive (Created, Available, Assigned, or Suspended).
            </p>
            {archiveEligibleSelected.length < selectedCards.length && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                {selectedCards.length - archiveEligibleSelected.length} selected card(s) are Activated, Change Requested, or already Archived and will be skipped automatically.
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={() => setShowArchiveModal(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                disabled={busy || archiveEligibleSelected.length === 0}
                onClick={() => void handleConfirmBulkArchive()}
                className="bg-slate-900 hover:bg-slate-800 text-white"
              >
                {busy ? 'Archiving…' : `Archive ${archiveEligibleSelected.length} Cards`}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Bulk Destination & CSV Update Modal */}
      <Dialog open={showBulkDestModal} onOpenChange={(v) => !v && !busy && setShowBulkDestModal(false)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Bulk Set Destinations ({selectedCards.length} Selected Cards)</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleApplyBulkDestination} className="space-y-4 mt-2 text-sm">
            <div className="flex gap-2 border-b border-slate-200 pb-2">
              <button
                type="button"
                onClick={() => setBulkDestTab('uniform')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                  bulkDestTab === 'uniform'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                Apply Same Mode to All Selected
              </button>
              <button
                type="button"
                onClick={() => setBulkDestTab('csv')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                  bulkDestTab === 'csv'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                Per-Card Destination CSV Mapping
              </button>
            </div>

            {bulkDestTab === 'uniform' ? (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label>Destination Mode</Label>
                  <div className="flex flex-wrap gap-2">
                    {(['direct_url', 'digital_profile', 'ai_review'] as const).map((m) => (
                      <Button
                        key={m}
                        type="button"
                        size="sm"
                        variant={bulkUniformMode === m ? 'default' : 'outline'}
                        onClick={() => setBulkUniformMode(m)}
                      >
                        {m === 'direct_url'
                          ? 'Direct URL'
                          : m === 'digital_profile'
                            ? 'Digital Profile'
                            : 'AI Review Experience'}
                      </Button>
                    ))}
                  </div>
                </div>

                {bulkUniformMode === 'direct_url' ? (
                  <div className="space-y-1">
                    <Label htmlFor="bulk-direct-url">Target HTTPS/HTTP URL *</Label>
                    <Input
                      id="bulk-direct-url"
                      type="url"
                      value={bulkUniformDirectUrl}
                      onChange={(e) => setBulkUniformDirectUrl(e.target.value)}
                      placeholder="https://example.com/welcome"
                      required
                    />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Input
                      value={bulkUniformBusinessName}
                      onChange={(e) => setBulkUniformBusinessName(e.target.value)}
                      placeholder="Business Name (Optional)"
                    />
                    <Input
                      value={bulkUniformDisplayName}
                      onChange={(e) => setBulkUniformDisplayName(e.target.value)}
                      placeholder="Display Name (Optional)"
                    />
                    <Input
                      type="url"
                      value={bulkUniformGoogleUrl}
                      onChange={(e) => setBulkUniformGoogleUrl(e.target.value)}
                      placeholder="Google Review URL (Optional)"
                    />
                    <Input
                      type="url"
                      value={bulkUniformWebsite}
                      onChange={(e) => setBulkUniformWebsite(e.target.value)}
                      placeholder="Website URL (Optional)"
                    />
                  </div>
                )}

                {selectedOverwriteCount > 0 && (
                  <label className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 font-medium">
                    <input
                      type="checkbox"
                      checked={bulkDestConfirmOverwrite}
                      onChange={(e) => setBulkDestConfirmOverwrite(e.target.checked)}
                      required
                    />
                    <span>
                      {selectedOverwriteCount} selected card(s) already have a configured destination. I confirm overwriting them across all {selectedCards.length} selected cards.
                    </span>
                  </label>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                  <span className="text-slate-600">
                    CSV targets ONLY the {selectedCards.length} selected card(s) via <code className="font-mono">cardCode</code>.
                  </span>
                  <div className="flex gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        downloadBlob(
                          new Blob([buildDestinationMappingCsv(selectedCards, baseUrl)], {
                            type: 'text/csv;charset=utf-8',
                          }),
                          'selected-cards-destinations.csv'
                        )
                      }
                    >
                      Download Selected CSV
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        downloadBlob(
                          new Blob([DESTINATION_CSV_TEMPLATE], { type: 'text/csv;charset=utf-8' }),
                          'destination-import-template.csv'
                        )
                      }
                    >
                      Template
                    </Button>
                  </div>
                </div>

                <input
                  type="file"
                  accept=".csv,text/csv"
                  className="block w-full text-xs text-slate-600"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    f.text().then((txt) => {
                      setDestCsvText(txt);
                      handlePreviewDestCsv(txt);
                    });
                  }}
                />

                <textarea
                  rows={5}
                  value={destCsvText}
                  onChange={(e) => setDestCsvText(e.target.value)}
                  placeholder={DESTINATION_CSV_TEMPLATE}
                  className="w-full rounded-lg border border-slate-200 p-2.5 font-mono text-xs"
                />

                <div className="flex items-center justify-between">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!destCsvText.trim()}
                    onClick={() => handlePreviewDestCsv(destCsvText)}
                  >
                    Validate Destination CSV
                  </Button>
                  {destCsvPreview && (
                    <span className="text-xs">
                      <strong className="text-emerald-700">{destCsvPreview.validRows.length} valid</strong> ·{' '}
                      <strong className="text-rose-700">{destCsvPreview.errors.length} errors</strong>
                    </span>
                  )}
                </div>

                {destCsvPreview && destCsvPreview.errors.length > 0 && (
                  <div className="max-h-28 overflow-y-auto rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800 space-y-1">
                    {destCsvPreview.errors.slice(0, 30).map((err, i) => (
                      <div key={i}>
                        Row {err.rowNumber} ({err.cardCode || 'N/A'}): {err.reason}
                      </div>
                    ))}
                  </div>
                )}

                {destCsvPreview && destCsvPreview.overwriteCount > 0 && (
                  <label className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 font-medium">
                    <input
                      type="checkbox"
                      checked={bulkDestConfirmOverwrite}
                      onChange={(e) => setBulkDestConfirmOverwrite(e.target.checked)}
                      required
                    />
                    <span>
                      {destCsvPreview.overwriteCount} card(s) already have live destinations. I confirm overwriting them.
                    </span>
                  </label>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="outline" disabled={busy} onClick={() => setShowBulkDestModal(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy} className="bg-indigo-600 hover:bg-indigo-700 text-white">
                {busy ? 'Applying…' : 'Apply Destination Updates'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
