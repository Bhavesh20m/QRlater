import { DEFAULT_QR_DESIGN, type QrDesignSettings } from '../types/platform.ts';

export interface QrDesignPreset {
  id: string;
  label: string;
  description: string;
  design: QrDesignSettings;
}

/**
 * Every preset keeps dark modules on a light background so the code stays
 * readable by phone cameras and older laser/CCD scanners. Logos only use the
 * existing 20% centre cutout with error-correction level H.
 */
export const QR_DESIGN_PRESETS: QrDesignPreset[] = [
  {
    id: 'classic',
    label: 'Classic',
    description: 'Crisp near-black modules on pure white, square edges.',
    design: { ...DEFAULT_QR_DESIGN, fgColor: '#0F172A', bgColor: '#FFFFFF', style: 'square' },
  },
  {
    id: 'ink',
    label: 'Soft Ink',
    description: 'Rounded modules on white for a softer, modern print.',
    design: { ...DEFAULT_QR_DESIGN, fgColor: '#111827', bgColor: '#FFFFFF', style: 'rounded' },
  },
  {
    id: 'indigo',
    label: 'Indigo',
    description: 'Indigo modules on a pale indigo card background.',
    design: { ...DEFAULT_QR_DESIGN, fgColor: '#3730A3', bgColor: '#EEF2FF', style: 'rounded' },
  },
  {
    id: 'ocean',
    label: 'Ocean',
    description: 'Deep teal-blue modules on a cool mist background.',
    design: { ...DEFAULT_QR_DESIGN, fgColor: '#075985', bgColor: '#F0F9FF', style: 'rounded' },
  },
  {
    id: 'forest',
    label: 'Forest',
    description: 'Emerald modules on a light mint background.',
    design: { ...DEFAULT_QR_DESIGN, fgColor: '#047857', bgColor: '#ECFDF5', style: 'rounded' },
  },
  {
    id: 'sunset',
    label: 'Sunset',
    description: 'Burnt orange modules on a warm cream background.',
    design: { ...DEFAULT_QR_DESIGN, fgColor: '#9A3412', bgColor: '#FFF7ED', style: 'rounded' },
  },
  {
    id: 'berry',
    label: 'Berry',
    description: 'Deep rose modules on a blush background.',
    design: { ...DEFAULT_QR_DESIGN, fgColor: '#9D174D', bgColor: '#FDF2F8', style: 'rounded' },
  },
  {
    id: 'mono',
    label: 'Mono',
    description: 'Slate modules on off-white, square edges — quiet and minimal.',
    design: { ...DEFAULT_QR_DESIGN, fgColor: '#1E293B', bgColor: '#F8FAFC', style: 'square' },
  },
  {
    id: 'link',
    label: 'Link',
    description: 'Rounded blue code with a link glyph in the centre.',
    design: { ...DEFAULT_QR_DESIGN, fgColor: '#1D4ED8', bgColor: '#FFFFFF', style: 'rounded', logoPreset: 'link' },
  },
  {
    id: 'store',
    label: 'Store',
    description: 'Rounded green code with a storefront glyph in the centre.',
    design: { ...DEFAULT_QR_DESIGN, fgColor: '#065F46', bgColor: '#FFFFFF', style: 'rounded', logoPreset: 'store' },
  },
];

export const DEFAULT_QR_DESIGN_PRESET_ID = QR_DESIGN_PRESETS[0].id;

export const QR_DESIGN_PRESET_STORAGE_KEY = 'qrlater.qrDesignPreset';

export function findQrDesignPreset(id: string | null | undefined): QrDesignPreset {
  return QR_DESIGN_PRESETS.find((preset) => preset.id === id) ?? QR_DESIGN_PRESETS[0];
}

export function readStoredQrDesignPresetId(): string {
  try {
    const stored = window.localStorage.getItem(QR_DESIGN_PRESET_STORAGE_KEY);
    if (stored && QR_DESIGN_PRESETS.some((preset) => preset.id === stored)) return stored;
  } catch {
    // Private-mode or blocked storage: fall back to the default preset.
  }
  return DEFAULT_QR_DESIGN_PRESET_ID;
}

export function storeQrDesignPresetId(id: string): void {
  try {
    window.localStorage.setItem(QR_DESIGN_PRESET_STORAGE_KEY, id);
  } catch {
    // Private-mode or blocked storage: the choice still holds for this session.
  }
}
