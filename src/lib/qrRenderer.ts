import QRCode from 'qrcode';
import { jsPDF } from 'jspdf';
import type { QrDesignSettings } from '../types/platform.ts';

function isFinderModule(row: number, col: number, count: number): boolean {
  const inTopLeft = row < 7 && col < 7;
  const inTopRight = row < 7 && col >= count - 7;
  const inBottomLeft = row >= count - 7 && col < 7;
  return inTopLeft || inTopRight || inBottomLeft;
}

function getPresetSvgInner(preset: QrDesignSettings['logoPreset'], color: string): string {
  switch (preset) {
    case 'link':
      return `<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`;
    case 'store':
      return `<path d="m2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7" fill="none" stroke="${color}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" fill="none" stroke="${color}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/><path d="M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4" fill="none" stroke="${color}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/><path d="M2 7h20" fill="none" stroke="${color}" stroke-width="2.1"/>`;
    case 'star':
      return `<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" fill="${color}" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/>`;
    case 'sparkles':
      return `<path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" fill="${color}"/>`;
    default:
      return '';
  }
}

export function buildQrSvgString(encodedUrl: string, design: QrDesignSettings): string {
  const qr = QRCode.create(encodedUrl || 'https://qrlater.app', {
    errorCorrectionLevel: design.errorCorrection,
  });

  const moduleCount = qr.modules.size;
  const margin = Math.max(0, design.margin);
  const totalModules = moduleCount + margin * 2;
  const outputSize = design.size || 512;

  const hasCustomLogo = Boolean(design.logoDataUrl);
  const hasPresetLogo = Boolean(design.logoPreset && design.logoPreset !== 'none');
  const hasLogo = hasCustomLogo || hasPresetLogo;

  // Keep center cutout strictly <= 18% of QR matrix so scanners decode reliably
  const cutoutModules = hasLogo ? Math.max(5, Math.floor(moduleCount * 0.2)) : 0;
  const cutoutStart = Math.floor((moduleCount - cutoutModules) / 2);
  const cutoutEnd = cutoutStart + cutoutModules;

  const rects: string[] = [];
  for (let r = 0; r < moduleCount; r++) {
    for (let c = 0; c < moduleCount; c++) {
      if (!qr.modules.get(r, c)) continue;
      if (hasLogo && r >= cutoutStart && r < cutoutEnd && c >= cutoutStart && c < cutoutEnd) {
        continue;
      }
      const x = c + margin;
      const y = r + margin;
      if (design.style === 'rounded' && !isFinderModule(r, c, moduleCount)) {
        rects.push(`<rect x="${x}" y="${y}" width="0.92" height="0.92" rx="0.32" ry="0.32"/>`);
      } else {
        rects.push(`<rect x="${x}" y="${y}" width="1" height="1"/>`);
      }
    }
  }

  const bgRect = design.transparentBg
    ? ''
    : `<rect width="${totalModules}" height="${totalModules}" fill="${design.bgColor}"/>`;

  let logoMarkup = '';
  if (hasLogo) {
    const cx = margin + cutoutStart;
    const cy = margin + cutoutStart;
    const padBg = design.transparentBg ? '#FFFFFF' : design.bgColor;
    const boxSize = cutoutModules;
    const innerPad = boxSize * 0.16;
    const innerSize = boxSize - innerPad * 2;

    logoMarkup += `<rect x="${cx}" y="${cy}" width="${boxSize}" height="${boxSize}" rx="${boxSize * 0.16}" fill="${padBg}"/>`;
    if (hasCustomLogo && design.logoDataUrl) {
      logoMarkup += `<image href="${design.logoDataUrl}" x="${cx + innerPad}" y="${cy + innerPad}" width="${innerSize}" height="${innerSize}" preserveAspectRatio="xMidYMid meet"/>`;
    } else if (hasPresetLogo) {
      const innerSvg = getPresetSvgInner(design.logoPreset, design.fgColor);
      logoMarkup += `<svg x="${cx + innerPad}" y="${cy + innerPad}" width="${innerSize}" height="${innerSize}" viewBox="0 0 24 24">${innerSvg}</svg>`;
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${outputSize}" height="${outputSize}" viewBox="0 0 ${totalModules} ${totalModules}" shape-rendering="${design.style === 'rounded' ? 'geometricPrecision' : 'crispEdges'}">`,
    bgRect,
    `<g fill="${design.fgColor}">${rects.join('')}</g>`,
    logoMarkup,
    `</svg>`,
  ].join('');
}

export async function renderQrToCanvas(
  encodedUrl: string,
  design: QrDesignSettings,
  targetSizePx = 1024
): Promise<HTMLCanvasElement> {
  const sizedDesign: QrDesignSettings = { ...design, size: targetSizePx };
  const svgString = buildQrSvgString(encodedUrl, sizedDesign);
  const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  const blobUrl = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Failed to render QR canvas.'));
      image.src = blobUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = targetSizePx;
    canvas.height = targetSizePx;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable.');
    ctx.drawImage(img, 0, 0, targetSizePx, targetSizePx);
    return canvas;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function safeFileSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'qrlater-code'
  );
}

export async function downloadQrPng(
  encodedUrl: string,
  design: QrDesignSettings,
  name: string,
  pixelSize = 1024
): Promise<void> {
  const canvas = await renderQrToCanvas(encodedUrl, design, pixelSize);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed.'))), 'image/png');
  });
  triggerDownload(blob, `${safeFileSlug(name)}.png`);
}

export function downloadQrSvg(encodedUrl: string, design: QrDesignSettings, name: string): void {
  const svgString = buildQrSvgString(encodedUrl, design);
  const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  triggerDownload(blob, `${safeFileSlug(name)}.svg`);
}

export interface SinglePdfOptions {
  widthInches: number;
  heightInches: number;
  businessName?: string;
  instructionText?: string;
  qrName: string;
}

export async function downloadSinglePrintPdf(
  encodedUrl: string,
  design: QrDesignSettings,
  options: SinglePdfOptions
): Promise<void> {
  const width = Math.max(1.5, Math.min(24, options.widthInches));
  const height = Math.max(1.5, Math.min(24, options.heightInches));

  const doc = new jsPDF({
    orientation: width >= height ? 'landscape' : 'portrait',
    unit: 'in',
    format: [width, height],
  });

  // Always print on solid white card stock surface if transparent background was selected
  const printDesign: QrDesignSettings = design.transparentBg
    ? { ...design, transparentBg: false, bgColor: '#FFFFFF' }
    : design;

  const canvas = await renderQrToCanvas(encodedUrl, printDesign, 1200);
  const dataUrl = canvas.toDataURL('image/png');

  const pad = Math.min(width, height) * 0.08;
  const hasTop = Boolean(options.businessName?.trim());
  const hasBottom = Boolean(options.instructionText?.trim());

  const topSpace = hasTop ? 0.28 : 0;
  const bottomSpace = hasBottom ? 0.28 : 0;
  const availW = width - pad * 2;
  const availH = height - pad * 2 - topSpace - bottomSpace;
  const qrSize = Math.max(0.8, Math.min(availW, availH));
  const qrX = (width - qrSize) / 2;
  const qrY = pad + topSpace + Math.max(0, (availH - qrSize) / 2);

  doc.setFillColor('#FFFFFF');
  doc.rect(0, 0, width, height, 'F');

  if (hasTop && options.businessName) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(Math.max(8, Math.min(18, width * 4.2)));
    doc.setTextColor('#0F172A');
    doc.text(options.businessName.trim().slice(0, 48), width / 2, pad + 0.16, {
      align: 'center',
    });
  }

  doc.addImage(dataUrl, 'PNG', qrX, qrY, qrSize, qrSize);

  if (hasBottom && options.instructionText) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(Math.max(8, Math.min(16, width * 3.8)));
    doc.setTextColor('#4338CA');
    doc.text(
      options.instructionText.trim().slice(0, 48),
      width / 2,
      qrY + qrSize + 0.2,
      { align: 'center' }
    );
  }

  doc.save(`${safeFileSlug(options.qrName)}-${width}x${height}in.pdf`);
}

export interface A4SheetItem {
  name: string;
  encodedUrl: string;
  design: QrDesignSettings;
}

export interface A4SheetOptions {
  columns?: 2 | 3;
  rows?: 3 | 4;
  businessName?: string;
  instructionText?: string;
  repeatSingle?: boolean;
  filename?: string;
}

export async function downloadA4SheetPdf(
  items: A4SheetItem[],
  options: A4SheetOptions
): Promise<void> {
  if (items.length === 0) return;

  const cols = options.columns || 2;
  const rows = options.rows || 3;
  const perPage = cols * rows;

  const expanded: A4SheetItem[] =
    options.repeatSingle && items.length === 1
      ? Array.from({ length: perPage }, () => items[0])
      : items;

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageW = 210;
  const pageH = 297;
  const marginX = 14;
  const marginY = 14;
  const gapX = 8;
  const gapY = 8;
  const cellW = (pageW - marginX * 2 - gapX * (cols - 1)) / cols;
  const cellH = (pageH - marginY * 2 - gapY * (rows - 1)) / rows;

  // Cache rendered canvases per unique URL+design
  const imageCache = new Map<string, string>();
  for (const item of items) {
    const key = `${item.encodedUrl}:${JSON.stringify(item.design)}`;
    if (!imageCache.has(key)) {
      const printDesign: QrDesignSettings = item.design.transparentBg
        ? { ...item.design, transparentBg: false, bgColor: '#FFFFFF' }
        : item.design;
      const canvas = await renderQrToCanvas(item.encodedUrl, printDesign, 900);
      imageCache.set(key, canvas.toDataURL('image/png'));
    }
  }

  for (let idx = 0; idx < expanded.length; idx++) {
    if (idx > 0 && idx % perPage === 0) {
      doc.addPage('a4', 'portrait');
    }
    const slot = idx % perPage;
    const col = slot % cols;
    const row = Math.floor(slot / cols);

    const x = marginX + col * (cellW + gapX);
    const y = marginY + row * (cellH + gapY);

    // Subtle light cut border
    doc.setDrawColor('#CBD5E1');
    doc.setLineWidth(0.25);
    doc.rect(x, y, cellW, cellH);

    const item = expanded[idx];
    const key = `${item.encodedUrl}:${JSON.stringify(item.design)}`;
    const dataUrl = imageCache.get(key)!;

    const topLabel = options.businessName?.trim() || item.name;
    const bottomLabel = options.instructionText?.trim() || 'Scan Me';

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(cols === 3 ? 9 : 11);
    doc.setTextColor('#0F172A');
    doc.text(topLabel.slice(0, 32), x + cellW / 2, y + 8, { align: 'center' });

    const qrBox = Math.min(cellW - 14, cellH - 24);
    const qrX = x + (cellW - qrBox) / 2;
    const qrY = y + 12;
    doc.addImage(dataUrl, 'PNG', qrX, qrY, qrBox, qrBox);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(cols === 3 ? 8.5 : 10);
    doc.setTextColor('#4338CA');
    doc.text(bottomLabel.slice(0, 32), x + cellW / 2, qrY + qrBox + 6.5, {
      align: 'center',
    });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor('#64748B');
    doc.text(item.name.slice(0, 36), x + cellW / 2, y + cellH - 3.5, {
      align: 'center',
    });
  }

  const fileBase = options.filename || (items.length === 1 ? `${safeFileSlug(items[0].name)}-a4-sheet` : 'qrlater-a4-batch');
  doc.save(`${fileBase}.pdf`);
}
