import JSZip from 'jszip';
import { jsPDF } from 'jspdf';
import { renderQrToCanvas } from './qrRenderer.ts';
import {
  buildNfcMappingCsv,
  buildPermanentCardUrl,
  buildPrintingInstructionsTxt,
  buildPrintingMappingCsv,
  buildPrintingReadmeTxt,
  verifyPrintingBatchCards,
} from '../shared/validation.ts';
import {
  DEFAULT_PRINT_LAYOUT,
  DEFAULT_QR_DESIGN,
  type CardRecord,
  type PrintLayoutConfig,
  type PrintingBatchCardItem,
  type PrintingBatchRecord,
  type QrDesignSettings,
} from '../types/platform.ts';

export interface PrintExportProgress {
  phase: 'verify' | 'qr' | 'pdf' | 'zip' | 'done';
  label: string;
  done: number;
  total: number;
}

export interface RenderedQrAsset {
  cardId: string;
  cardCode: string;
  qrFilename: string;
  dataUrl: string;
  blob: Blob;
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function getSafePrintQrDesign(design?: QrDesignSettings): QrDesignSettings {
  const base = design ? { ...DEFAULT_QR_DESIGN, ...design } : { ...DEFAULT_QR_DESIGN };
  return {
    ...base,
    transparentBg: false,
    bgColor: '#FFFFFF',
    errorCorrection: base.errorCorrection === 'L' ? 'M' : base.errorCorrection,
    margin: Math.max(2, base.margin || 2),
  };
}

function sanitizeHexColor(hex: string | undefined, fallback: string): string {
  const trimmed = (hex || '').trim();
  return /^#[0-9A-Fa-f]{6}$/.test(trimmed) ? trimmed : fallback;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = sanitizeHexColor(hex, '#3730A3').slice(1);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

export async function generateQrAssetsForItems(
  items: Array<Pick<PrintingBatchCardItem, 'cardId' | 'cardCode' | 'permanentUrl' | 'qrFilename'>>,
  design?: QrDesignSettings,
  onProgress?: (progress: PrintExportProgress) => void
): Promise<Map<string, RenderedQrAsset>> {
  const printDesign = getSafePrintQrDesign(design);
  // High-res crisp PNG (800px for 300+ cards to protect browser RAM, 1024px otherwise)
  const pixelSize = items.length > 350 ? 768 : 1024;
  const assets = new Map<string, RenderedQrAsset>();
  const seenUrls = new Set<string>();

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item.permanentUrl || seenUrls.has(item.permanentUrl)) {
      throw new Error(`Duplicate or missing permanent URL for ${item.cardCode}; aborted QR generation.`);
    }
    seenUrls.add(item.permanentUrl);

    const canvas = await renderQrToCanvas(item.permanentUrl, printDesign, pixelSize);
    const dataUrl = canvas.toDataURL('image/png');
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error(`Failed encoding PNG for ${item.cardCode}`))),
        'image/png'
      );
    });

    assets.set(item.cardId, {
      cardId: item.cardId,
      cardCode: item.cardCode,
      qrFilename: item.qrFilename,
      dataUrl,
      blob,
    });

    if (onProgress && (i % 10 === 0 || i === items.length - 1)) {
      onProgress({
        phase: 'qr',
        label: `Rendering unique QR code ${i + 1} of ${items.length} (${item.cardCode})`,
        done: i + 1,
        total: items.length,
      });
    }
    if (i % 12 === 11) {
      await yieldToMainThread();
    }
  }

  if (assets.size !== items.length) {
    throw new Error(`QR asset count mismatch (${assets.size} vs ${items.length}).`);
  }

  return assets;
}

function drawCardArtworkOnPdf(params: {
  doc: jsPDF;
  x: number;
  y: number;
  w: number;
  h: number;
  item: PrintingBatchCardItem;
  batchCode: string;
  qrDataUrl: string;
  layout: PrintLayoutConfig;
}): void {
  const { doc, x, y, w, h, item, batchCode, qrDataUrl, layout } = params;
  const [ar, ag, ab] = hexToRgb(layout.accentColor);
  const pad = Math.max(2.5, Math.min(w, h) * 0.065);

  // Card surface + cut guide border
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.22);
  doc.rect(x, y, w, h, 'FD');

  // Top accent bar
  const barH = Math.max(6, Math.min(11, h * 0.175));
  doc.setFillColor(ar, ag, ab);
  doc.rect(x, y, w, barH, 'F');

  // Optional logo / brand title inside accent header
  let textStartX = x + pad;
  if (layout.includeLogo && layout.logoDataUrl && layout.logoDataUrl.startsWith('data:image/')) {
    try {
      const logoSize = Math.max(3.5, barH - 2.2);
      const fmt = layout.logoDataUrl.includes('image/jpeg') || layout.logoDataUrl.includes('image/jpg') ? 'JPEG' : 'PNG';
      doc.addImage(layout.logoDataUrl, fmt, x + pad, y + (barH - logoSize) / 2, logoSize, logoSize);
      textStartX += logoSize + 1.8;
    } catch {
      // Ignore invalid optional logo image data
    }
  }

  if (layout.includeBrandName) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(Math.max(6.5, Math.min(10, h * 0.165)));
    doc.setTextColor(255, 255, 255);
    const brandText = (layout.brandTitle || 'QRLater Enterprise').trim().slice(0, 32);
    doc.text(brandText, textStartX, y + barH * 0.65);
  }

  // Sequence number badge on right side of header bar
  doc.setFont('courier', 'bold');
  doc.setFontSize(6.5);
  doc.setTextColor(224, 231, 255);
  doc.text(`#${String(item.sequenceNumber).padStart(4, '0')}`, x + w - pad, y + barH * 0.65, {
    align: 'right',
  });

  // Content area below bar
  const contentTop = y + barH + pad * 0.75;
  const contentH = h - barH - pad * 1.5;

  if (w >= h) {
    // Standard Landscape PVC Card (e.g., CR80 85.6 x 54 mm): QR right, details left
    const qrSize = Math.max(18, Math.min(contentH, w * 0.42));
    const qrX = x + w - pad - qrSize;
    const qrY = contentTop + Math.max(0, (contentH - qrSize) / 2);

    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.2);
    doc.rect(qrX - 0.8, qrY - 0.8, qrSize + 1.6, qrSize + 1.6);
    doc.addImage(qrDataUrl, 'PNG', qrX, qrY, qrSize, qrSize);

    const leftMaxW = Math.max(20, qrX - (x + pad) - 3);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(Math.max(7.5, Math.min(11, w * 0.115)));
    doc.setTextColor(15, 23, 42);
    doc.text((item.cardName || item.cardCode).slice(0, 28), x + pad, contentTop + 5.5, {
      maxWidth: leftMaxW,
    });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(ar, ag, ab);
    doc.text('TAP NFC OR SCAN QR', x + pad, contentTop + 13.5);

    if (layout.includeCardId) {
      doc.setFont('courier', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(15, 23, 42);
      doc.text(`ID: ${item.cardCode}`, x + pad, contentTop + contentH - 7.5, {
        maxWidth: leftMaxW,
      });
    }

    doc.setFont('courier', 'normal');
    doc.setFontSize(5.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`${batchCode} · /c/${item.slug}`, x + pad, contentTop + contentH - 2, {
      maxWidth: leftMaxW,
    });
  } else {
    // Portrait Card / Standee layout: QR centered, Card ID below
    const qrSize = Math.max(18, Math.min(w - pad * 2, contentH * 0.62));
    const qrX = x + (w - qrSize) / 2;
    const qrY = contentTop + 2;
    doc.addImage(qrDataUrl, 'PNG', qrX, qrY, qrSize, qrSize);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text((item.cardName || item.cardCode).slice(0, 28), x + w / 2, qrY + qrSize + 5, {
      align: 'center',
    });

    if (layout.includeCardId) {
      doc.setFont('courier', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(ar, ag, ab);
      doc.text(item.cardCode, x + w / 2, qrY + qrSize + 10, { align: 'center' });
    }

    doc.setFont('courier', 'normal');
    doc.setFontSize(5.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`/c/${item.slug}`, x + w / 2, y + h - pad * 0.6, { align: 'center' });
  }
}

export async function generatePrintReadyPdfBlob(params: {
  batchCode: string;
  items: PrintingBatchCardItem[];
  layout?: Partial<PrintLayoutConfig>;
  qrAssets: Map<string, RenderedQrAsset>;
  onProgress?: (progress: PrintExportProgress) => void;
}): Promise<Blob> {
  const layout: PrintLayoutConfig = {
    ...DEFAULT_PRINT_LAYOUT,
    ...(params.layout || {}),
  };
  const cardW = Math.max(30, Math.min(300, Number(layout.cardWidthMm) || 85.6));
  const cardH = Math.max(30, Math.min(300, Number(layout.cardHeightMm) || 54));
  const sortedItems = [...params.items].sort((a, b) => a.sequenceNumber - b.sequenceNumber);

  if (sortedItems.length === 0) {
    throw new Error('Cannot generate a PDF with zero cards.');
  }

  let doc: jsPDF;
  let slotsPerPage = 1;
  let cols = 1;
  let marginX = 0;
  let marginY = 0;
  let spacing = 0;
  let sheetW = cardW;
  let sheetH = cardH;
  let orientation: 'landscape' | 'portrait' = cardW >= cardH ? 'landscape' : 'portrait';

  if (layout.mode === 'single_per_page') {
    doc = new jsPDF({
      orientation,
      unit: 'mm',
      format: [cardW, cardH],
    });
  } else {
    cols = Math.max(1, Math.min(8, Math.floor(Number(layout.columns) || 2)));
    const rows = Math.max(1, Math.min(12, Math.floor(Number(layout.rows) || 4)));
    marginX = Math.max(2, Math.min(40, Number(layout.marginMm) || 10));
    marginY = marginX;
    spacing = Math.max(0, Math.min(30, Number(layout.spacingMm) || 6));
    slotsPerPage = cols * rows;

    const neededW = marginX * 2 + cols * cardW + (cols - 1) * spacing;
    const neededH = marginY * 2 + rows * cardH + (rows - 1) * spacing;

    if (neededW <= 210 && neededH <= 297) {
      sheetW = 210;
      sheetH = 297;
      orientation = 'portrait';
    } else if (neededW <= 297 && neededH <= 210) {
      sheetW = 297;
      sheetH = 210;
      orientation = 'landscape';
    } else {
      sheetW = Math.ceil(neededW);
      sheetH = Math.ceil(neededH);
      orientation = sheetW >= sheetH ? 'landscape' : 'portrait';
    }

    // Center the card grid cleanly within the sheet when sheet is A4
    marginX = Math.max(marginX, (sheetW - (cols * cardW + (cols - 1) * spacing)) / 2);
    marginY = Math.max(marginY, (sheetH - (rows * cardH + (rows - 1) * spacing)) / 2);

    doc = new jsPDF({
      orientation,
      unit: 'mm',
      format: [sheetW, sheetH],
    });
  }

  for (let idx = 0; idx < sortedItems.length; idx++) {
    const item = sortedItems[idx];
    const asset = params.qrAssets.get(item.cardId);
    if (!asset) {
      throw new Error(`Missing QR asset for card ${item.cardCode} (#${item.sequenceNumber}).`);
    }

    if (layout.mode === 'single_per_page') {
      if (idx > 0) {
        doc.addPage([cardW, cardH], cardW >= cardH ? 'landscape' : 'portrait');
      }
      drawCardArtworkOnPdf({
        doc,
        x: 0,
        y: 0,
        w: cardW,
        h: cardH,
        item,
        batchCode: params.batchCode,
        qrDataUrl: asset.dataUrl,
        layout,
      });
    } else {
      if (idx > 0 && idx % slotsPerPage === 0) {
        doc.addPage([sheetW, sheetH], orientation);
      }
      const slot = idx % slotsPerPage;
      const col = slot % cols;
      const row = Math.floor(slot / cols);
      const x = marginX + col * (cardW + spacing);
      const y = marginY + row * (cardH + spacing);

      drawCardArtworkOnPdf({
        doc,
        x,
        y,
        w: cardW,
        h: cardH,
        item,
        batchCode: params.batchCode,
        qrDataUrl: asset.dataUrl,
        layout,
      });
    }

    if (params.onProgress && (idx % 15 === 0 || idx === sortedItems.length - 1)) {
      params.onProgress({
        phase: 'pdf',
        label: `Composing print-ready PDF card ${idx + 1} of ${sortedItems.length}`,
        done: idx + 1,
        total: sortedItems.length,
      });
    }
    if (idx % 20 === 19) {
      await yieldToMainThread();
    }
  }

  return doc.output('blob');
}

export function generateSelectedCardsCsvBlob(cards: CardRecord[], baseUrl: string): Blob {
  const header =
    'cardCode,slug,name,cardType,status,printingStatus,printingBatchCode,assignedRetailer,customerName,destinationType,directUrl,permanentUrl,nfcUrl';
  const rows = cards.map((c) => {
    const permanentUrl = buildPermanentCardUrl(baseUrl, c.slug);
    return [
      c.cardCode,
      c.slug,
      `"${c.name.replace(/"/g, '""')}"`,
      c.cardType,
      c.status,
      c.printingStatus || 'unbatched',
      c.printingBatchCode || '',
      `"${(c.assignedRetailerName || '').replace(/"/g, '""')}"`,
      `"${(c.customerName || '').replace(/"/g, '""')}"`,
      c.destinationType,
      `"${(c.directUrl || '').replace(/"/g, '""')}"`,
      permanentUrl,
      `${permanentUrl}?src=nfc`,
    ].join(',');
  });
  return new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
}

export async function generateQrCodesZipBlob(params: {
  cards: CardRecord[];
  baseUrl: string;
  batchCode?: string;
  design?: QrDesignSettings;
  onProgress?: (progress: PrintExportProgress) => void;
}): Promise<Blob> {
  params.onProgress?.({
    phase: 'verify',
    label: `Verifying ${params.cards.length} selected cards before QR export…`,
    done: 0,
    total: params.cards.length,
  });

  const verification = verifyPrintingBatchCards(params.cards, params.baseUrl, params.cards.length);
  if (!verification.valid) {
    throw new Error(`Pre-export verification failed:\n${verification.errors.slice(0, 5).join('\n')}`);
  }

  const batchItems: PrintingBatchCardItem[] = verification.verifiedItems.map((v) => ({
    id: `exp_${v.cardId}`,
    batchId: params.batchCode || 'AD-HOC',
    ...v,
  }));

  const qrAssets = await generateQrAssetsForItems(batchItems, params.design, params.onProgress);
  const zip = new JSZip();
  const folder = zip.folder('qr-codes');
  if (!folder) throw new Error('Unable to create ZIP archive folder.');

  for (const item of batchItems) {
    const asset = qrAssets.get(item.cardId);
    if (!asset) throw new Error(`Missing QR asset for ${item.cardCode}`);
    folder.file(item.qrFilename, asset.blob);
  }

  const csvContent = buildPrintingMappingCsv(
    { batchCode: params.batchCode || 'SELECTED-CARDS', workflowStage: 'print_files_generated' },
    batchItems
  );
  zip.file('card-to-qr-mapping.csv', csvContent);

  params.onProgress?.({
    phase: 'zip',
    label: 'Compressing QR code archive…',
    done: batchItems.length,
    total: batchItems.length,
  });

  const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  params.onProgress?.({ phase: 'done', label: 'QR archive ready.', done: batchItems.length, total: batchItems.length });
  return zipBlob;
}

export async function generatePrintPdfForCards(params: {
  cards: CardRecord[];
  baseUrl: string;
  batchCode?: string;
  layout?: Partial<PrintLayoutConfig>;
  onProgress?: (progress: PrintExportProgress) => void;
}): Promise<Blob> {
  const verification = verifyPrintingBatchCards(params.cards, params.baseUrl, params.cards.length);
  if (!verification.valid) {
    throw new Error(`Pre-export verification failed:\n${verification.errors.slice(0, 5).join('\n')}`);
  }

  const items: PrintingBatchCardItem[] = verification.verifiedItems.map((v) => ({
    id: `pdf_${v.cardId}`,
    batchId: params.batchCode || 'SELECTED-CARDS',
    ...v,
  }));

  const qrAssets = await generateQrAssetsForItems(items, params.layout?.qrDesign, params.onProgress);
  const pdfBlob = await generatePrintReadyPdfBlob({
    batchCode: params.batchCode || 'SELECTED-CARDS',
    items,
    layout: params.layout,
    qrAssets,
    onProgress: params.onProgress,
  });

  params.onProgress?.({ phase: 'done', label: 'Print-ready PDF ready.', done: items.length, total: items.length });
  return pdfBlob;
}

export async function generateCompletePrintPackageZipBlob(params: {
  batch: PrintingBatchRecord;
  items: PrintingBatchCardItem[];
  nfcInstructions: string;
  onProgress?: (progress: PrintExportProgress) => void;
}): Promise<{ zipBlob: Blob; pdfBlob: Blob }> {
  const { batch, items, nfcInstructions, onProgress } = params;

  onProgress?.({
    phase: 'verify',
    label: `Verifying ${items.length} unique card mappings in ${batch.batchCode}…`,
    done: 0,
    total: items.length,
  });

  if (items.length === 0) {
    throw new Error('This printing batch contains zero cards.');
  }
  if (items.length !== batch.cardCount) {
    throw new Error(`Batch card count mismatch (${items.length} items vs ${batch.cardCount} expected).`);
  }

  const seenCodes = new Set<string>();
  const seenUrls = new Set<string>();
  const seenFiles = new Set<string>();
  for (const item of items) {
    if (seenCodes.has(item.cardCode)) {
      throw new Error(`Duplicate Card ID "${item.cardCode}" found in batch ${batch.batchCode}.`);
    }
    if (seenUrls.has(item.permanentUrl)) {
      throw new Error(`Duplicate Permanent URL "${item.permanentUrl}" found in batch ${batch.batchCode}.`);
    }
    if (seenFiles.has(item.qrFilename)) {
      throw new Error(`Duplicate QR filename "${item.qrFilename}" found in batch ${batch.batchCode}.`);
    }
    seenCodes.add(item.cardCode);
    seenUrls.add(item.permanentUrl);
    seenFiles.add(item.qrFilename);
  }

  const layout: PrintLayoutConfig = {
    ...DEFAULT_PRINT_LAYOUT,
    ...(batch.layoutConfig || {}),
  };

  const qrAssets = await generateQrAssetsForItems(items, layout.qrDesign, onProgress);
  const pdfBlob = await generatePrintReadyPdfBlob({
    batchCode: batch.batchCode,
    items,
    layout,
    qrAssets,
    onProgress,
  });

  onProgress?.({
    phase: 'zip',
    label: `Packaging PDF, CSV mappings, ${items.length} QR PNGs, README, and NFC instructions…`,
    done: 0,
    total: items.length,
  });

  const zip = new JSZip();
  zip.file('print-ready-cards.pdf', pdfBlob);
  zip.file('card-to-qr-mapping.csv', buildPrintingMappingCsv(batch, items));
  zip.file('nfc-programming-mapping.csv', buildNfcMappingCsv(batch, items));
  zip.file('README.txt', buildPrintingReadmeTxt(batch, items, layout));
  zip.file('PRINTING-INSTRUCTIONS.txt', buildPrintingInstructionsTxt(batch, nfcInstructions));

  const qrFolder = zip.folder('qr-codes');
  if (!qrFolder) throw new Error('Unable to initialize qr-codes folder inside ZIP.');

  const sortedItems = [...items].sort((a, b) => a.sequenceNumber - b.sequenceNumber);
  for (let i = 0; i < sortedItems.length; i++) {
    const item = sortedItems[i];
    const asset = qrAssets.get(item.cardId);
    if (!asset) throw new Error(`Missing rendered QR image for ${item.cardCode}.`);
    qrFolder.file(item.qrFilename, asset.blob);
    if (i % 25 === 24) await yieldToMainThread();
  }

  const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  onProgress?.({
    phase: 'done',
    label: `Complete print package ready (${items.length} unique cards).`,
    done: items.length,
    total: items.length,
  });

  return { zipBlob, pdfBlob };
}
