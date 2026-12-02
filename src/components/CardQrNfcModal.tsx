import React, { useMemo, useState } from 'react';
import { Check, Copy, Download, ExternalLink, FileText, Nfc, QrCode } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './ui/dialog.tsx';
import { Button } from './ui/button.tsx';
import { buildQrSvgString, downloadQrPng, downloadQrSvg, downloadSinglePrintPdf } from '../lib/qrRenderer.ts';
import {
  QR_DESIGN_PRESETS,
  findQrDesignPreset,
  readStoredQrDesignPresetId,
  storeQrDesignPresetId,
} from '../lib/qrDesignPresets.ts';
import { buildPermanentCardUrl } from '../shared/validation.ts';
import type { CardRecord } from '../types/platform.ts';

interface CardQrNfcModalProps {
  card: CardRecord | null;
  baseUrl: string;
  nfcInstructions?: string;
  open: boolean;
  onClose: () => void;
  /** Owner-only: show the QR design picker. Retailers always use the default design. */
  showDesignOptions?: boolean;
}

export function CardQrNfcModal({
  card,
  baseUrl,
  nfcInstructions,
  open,
  onClose,
  showDesignOptions = true,
}: CardQrNfcModalProps) {
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [busyExport, setBusyExport] = useState(false);
  const [presetId, setPresetId] = useState<string>(() => readStoredQrDesignPresetId());
  const [transparentBg, setTransparentBg] = useState(false);

  const permanentUrl = useMemo(() => {
    if (!card) return '';
    return buildPermanentCardUrl(baseUrl || window.location.origin, card.slug);
  }, [baseUrl, card]);

  const design = useMemo(() => findQrDesignPreset(presetId).design, [presetId]);

  // Export-only: keeps the on-screen design while dropping the background from
  // the PNG/SVG files. The print PDF always lays down white card stock.
  const exportDesign = useMemo(
    () => (transparentBg ? { ...design, transparentBg: true } : design),
    [design, transparentBg]
  );
  const exportName = transparentBg ? `${card?.cardCode}-transparent` : card?.cardCode || '';

  const svgMarkup = useMemo(() => {
    if (!permanentUrl) return '';
    return buildQrSvgString(permanentUrl, { ...design, size: 220 });
  }, [permanentUrl, design]);

  const presetPreviews = useMemo(() => {
    if (!permanentUrl) return [];
    return QR_DESIGN_PRESETS.map((preset) => ({
      ...preset,
      svg: buildQrSvgString(permanentUrl, { ...preset.design, size: 48, margin: 2 }),
    }));
  }, [permanentUrl]);

  if (!card) return null;

  const selectPreset = (id: string) => {
    setPresetId(id);
    storeQrDesignPresetId(id);
  };

  const copyPermanentUrl = async () => {
    await navigator.clipboard.writeText(permanentUrl);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 1800);
  };

  const handlePng = async () => {
    setBusyExport(true);
    try {
      await downloadQrPng(permanentUrl, exportDesign, exportName, 1024);
    } finally {
      setBusyExport(false);
    }
  };

  const handleSvg = () => {
    downloadQrSvg(permanentUrl, exportDesign, exportName);
  };

  const handlePdf = async () => {
    setBusyExport(true);
    try {
      await downloadSinglePrintPdf(permanentUrl, design, {
        widthInches: 3.5,
        heightInches: 2,
        businessName: card.name,
        instructionText: `Card ID: ${card.cardCode}`,
        qrName: card.cardCode,
      });
    } finally {
      setBusyExport(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <QrCode className="h-5 w-5 text-indigo-600" />
            Permanent QR &amp; NFC Card Package — {card.cardCode}
          </DialogTitle>
        </DialogHeader>

        <div className="grid grid-cols-1 md:grid-cols-[220px_1fr] gap-5 mt-2">
          <div className="flex flex-col items-center justify-center rounded-xl border border-slate-200 bg-white p-4">
            <div
              className="w-[180px] h-[180px] flex items-center justify-center"
              dangerouslySetInnerHTML={{ __html: svgMarkup }}
            />
            <span className="mt-2 font-mono text-xs text-slate-600">{card.cardCode}</span>
          </div>

          <div className="space-y-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Shared Permanent QR &amp; NFC URL
              </p>
              <div className="mt-1.5 flex items-center gap-2">
                <code className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-mono text-slate-800 break-all">
                  {permanentUrl}
                </code>
                <Button type="button" size="sm" variant="outline" onClick={() => void copyPermanentUrl()}>
                  {copiedUrl ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
                </Button>
              </div>
              <p className="mt-1.5 text-xs text-slate-500">
                Both the printed QR code and NFC NDEF tag encode this permanent URL. Updating the destination never changes this link.
              </p>
            </div>

            {showDesignOptions && (
            <div>
              <div className="flex items-baseline justify-between gap-3">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">QR Design</p>
                <p className="text-[11px] text-slate-500">{findQrDesignPreset(presetId).label}</p>
              </div>
              <div className="mt-2 grid grid-cols-5 gap-2">
                {presetPreviews.map((preset) => {
                  const selected = preset.id === presetId;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => selectPreset(preset.id)}
                      aria-pressed={selected}
                      title={preset.description}
                      className={`flex flex-col items-center gap-1 rounded-xl border p-1.5 transition ${
                        selected
                          ? 'border-indigo-500 bg-indigo-50/60 ring-2 ring-indigo-200'
                          : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      <span
                        className="w-11 h-11 flex items-center justify-center overflow-hidden rounded-md bg-white"
                        dangerouslySetInnerHTML={{ __html: preset.svg }}
                      />
                      <span
                        className={`text-[10px] font-medium leading-tight ${
                          selected ? 'text-indigo-700' : 'text-slate-600'
                        }`}
                      >
                        {preset.label}
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="mt-2 text-[11px] text-slate-500">
                Applies to the preview and every download — PNG, SVG and the print PDF.
              </p>
            </div>
            )}

            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" disabled={busyExport} onClick={() => void handlePng()}>
                <Download className="h-3.5 w-3.5 mr-1.5" />
                PNG
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={handleSvg}>
                <Download className="h-3.5 w-3.5 mr-1.5" />
                SVG
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={busyExport} onClick={() => void handlePdf()}>
                <FileText className="h-3.5 w-3.5 mr-1.5" />
                Print PDF (3.5×2&quot;)
              </Button>
              <a
                href={`/c/${card.slug}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50"
              >
                <ExternalLink className="h-3.5 w-3.5 mr-1.5" />
                Test /c/{card.slug.slice(0, 8)}…
              </a>
            </div>

            <label className="flex items-start gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={transparentBg}
                onChange={(e) => setTransparentBg(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>
                Transparent background
                <span className="block text-[11px] text-slate-500">
                  PNG and SVG download with no background. Print PDF always prints on white.
                </span>
              </span>
            </label>

            <div className="rounded-lg border border-indigo-100 bg-indigo-50/60 p-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-900">
                <Nfc className="h-4 w-4 text-indigo-600" />
                NFC Tag Programming Instructions
              </div>
              <pre className="mt-1.5 whitespace-pre-wrap font-sans text-xs text-slate-700 leading-relaxed">
                {nfcInstructions ||
                  'Write an NDEF URL record containing the exact Permanent Card URL above using NFC Tools or your hardware encoder.'}
              </pre>
            </div>
          </div>
        </div>

      </DialogContent>
    </Dialog>
  );
}
