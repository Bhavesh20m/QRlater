import {
  ALL_PROFILE_FIELDS,
  type AiReviewConfigRecord,
  type AiReviewDraftRecord,
  type AiWritingStyle,
  type AllowedDestinationMode,
  type BulkDestinationCsvRow,
  type CardPrintingStatus,
  type CardRecord,
  type CardReviewAnalyticsRow,
  type CardStatus,
  type CardType,
  type InternalReviewRecord,
  type PrintLayoutConfig,
  type PrintingBatchCardItem,
  type PrintingBatchRecord,
  type PrintingVerificationResult,
  type PrintingWorkflowStage,
  type ProfileData,
  type ProfileFieldKey,
  type PublicAiReviewConfig,
  type ReviewAnalyticsSummary,
  type ReviewEventRecord,
  type ReviewLanguage,
} from '../types/platform.ts';

const SLUG_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ';

export function generateSecureId(prefix = 'id', randomLen = 14): string {
  const bytes = new Uint8Array(randomLen);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < randomLen; i++) {
    out += SLUG_ALPHABET[bytes[i] % SLUG_ALPHABET.length];
  }
  return prefix ? `${prefix}_${out}` : out;
}

export function generateSecureSlug(length = 14): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += SLUG_ALPHABET[bytes[i] % SLUG_ALPHABET.length];
  }
  return out;
}

export function generateCardCode(prefix = 'NFC'): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let suffix = '';
  for (let i = 0; i < 6; i++) {
    suffix += chars[bytes[i] % chars.length];
  }
  return `${prefix}-${suffix}`;
}

export function buildPermanentCardUrl(baseUrl: string, slug: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return `${cleanBase}/c/${slug}`;
}

export function extractSlugFromScan(rawScanned: string): { slug: string | null; cardCode: string | null } {
  const trimmed = rawScanned.trim();
  if (!trimmed) return { slug: null, cardCode: null };

  // Check URL containing /c/<slug>
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const parsed = new URL(trimmed);
      const match = parsed.pathname.match(/\/c\/([a-zA-Z0-9_-]{8,64})\/?$/);
      if (match) {
        return { slug: match[1], cardCode: null };
      }
    }
  } catch {
    // Fall through to raw string parsing
  }

  const pathMatch = trimmed.match(/(?:^|\/)c\/([a-zA-Z0-9_-]{8,64})\/?(?:[?#].*)?$/);
  if (pathMatch) {
    return { slug: pathMatch[1], cardCode: null };
  }

  // Raw Card ID e.g. NFC-2026-0001 or NFC-A7K9P2
  if (/^[A-Z0-9_-]{3,64}$/.test(trimmed.toUpperCase()) && trimmed.includes('-')) {
    return { slug: null, cardCode: trimmed.toUpperCase() };
  }

  // Raw slug fallback
  if (/^[a-zA-Z0-9_-]{8,64}$/.test(trimmed)) {
    return { slug: trimmed, cardCode: trimmed.toUpperCase() };
  }

  return { slug: null, cardCode: null };
}

export interface UrlValidationResult {
  valid: boolean;
  normalizedUrl: string;
  error?: string;
}

export function validateDestinationUrl(rawInput: string, required = false): UrlValidationResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return required
      ? { valid: false, normalizedUrl: '', error: 'Destination URL is required.' }
      : { valid: true, normalizedUrl: '' };
  }

  if (trimmed.length > 2048) {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'URL must be 2,048 characters or fewer.',
    };
  }

  if (/[\s\u0000-\u001F\u007F]/.test(trimmed)) {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'URL cannot contain spaces or control characters.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'Please enter a valid URL starting with https:// or http://.',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'Only http:// and https:// destination URLs are allowed.',
    };
  }

  if (!parsed.hostname || parsed.hostname.length < 2 || (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost')) {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'Please enter a valid domain name (for example, https://example.com).',
    };
  }

  return {
    valid: true,
    normalizedUrl: parsed.toString(),
  };
}

export function validateEmail(rawEmail: string): { valid: boolean; email: string; error?: string } {
  const email = rawEmail.trim().toLowerCase();
  if (!email) {
    return { valid: false, email, error: 'Email address is required.' };
  }
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  if (!emailRegex.test(email) || email.length > 200) {
    return { valid: false, email, error: 'Please enter a valid email address.' };
  }
  return { valid: true, email };
}

export function validatePasswordStrength(password: string): { valid: boolean; error?: string } {
  if (typeof password !== 'string' || password.length < 8) {
    return { valid: false, error: 'Password must be at least 8 characters long.' };
  }
  if (password.length > 128) {
    return { valid: false, error: 'Password must be 128 characters or fewer.' };
  }
  if (/^\s+$/.test(password)) {
    return { valid: false, error: 'Password cannot be only whitespace.' };
  }
  return { valid: true };
}

export function validateConfirmPassword(
  password: string,
  confirmPassword: string
): { valid: boolean; error?: string } {
  const strength = validatePasswordStrength(password);
  if (!strength.valid) return strength;
  if (password !== confirmPassword) {
    return { valid: false, error: 'New password and confirmation do not match.' };
  }
  return { valid: true };
}

export function sanitizeProfileData(
  input: ProfileData,
  allowedFields: ProfileFieldKey[]
): { valid: boolean; profileData: ProfileData; error?: string } {
  const clean: ProfileData = {};
  const allowedSet = new Set<ProfileFieldKey>(allowedFields);

  for (const fieldDef of ALL_PROFILE_FIELDS) {
    if (!allowedSet.has(fieldDef.key)) continue;
    const rawVal = input[fieldDef.key];
    if (typeof rawVal !== 'string') continue;
    const trimmed = rawVal.trim();
    if (!trimmed) continue;

    if (fieldDef.isUrl) {
      const check = validateDestinationUrl(trimmed, false);
      if (!check.valid) {
        return { valid: false, profileData: {}, error: `${fieldDef.label}: ${check.error}` };
      }
      clean[fieldDef.key] = check.normalizedUrl;
    } else if (fieldDef.key === 'bio') {
      clean[fieldDef.key] = trimmed.slice(0, 400);
    } else if (fieldDef.key === 'emailPublic') {
      const em = validateEmail(trimmed);
      if (!em.valid) {
        return { valid: false, profileData: {}, error: `${fieldDef.label}: ${em.error}` };
      }
      clean[fieldDef.key] = em.email;
    } else if (fieldDef.key === 'phonePublic') {
      clean[fieldDef.key] = trimmed.slice(0, 40);
    } else if (fieldDef.key === 'whatsapp') {
      if (/^https?:\/\//i.test(trimmed)) {
        const check = validateDestinationUrl(trimmed, false);
        if (!check.valid) {
          return { valid: false, profileData: {}, error: `WhatsApp: ${check.error}` };
        }
        clean.whatsapp = check.normalizedUrl;
      } else {
        clean.whatsapp = trimmed.slice(0, 200);
      }
    } else {
      clean[fieldDef.key] = trimmed.slice(0, 120);
    }
  }

  return { valid: true, profileData: clean };
}

const VALID_TRANSITIONS: Record<CardStatus, CardStatus[]> = {
  Created: ['Available', 'Assigned', 'Suspended', 'Archived'],
  Available: ['Assigned', 'Suspended', 'Archived'],
  Assigned: ['Available', 'Assigned', 'Activated', 'Suspended', 'Archived'],
  Activated: ['Change Requested', 'Suspended', 'Archived', 'Available', 'Assigned'],
  'Change Requested': ['Activated', 'Suspended', 'Archived', 'Assigned'],
  Suspended: ['Available', 'Assigned', 'Activated', 'Archived'],
  Archived: ['Available', 'Suspended'],
};

export function isValidCardTransition(from: CardStatus, to: CardStatus): boolean {
  if (from === to) return true;
  return VALID_TRANSITIONS[from]?.includes(to) ?? false;
}

export interface CsvImportRowInput {
  rowNumber: number;
  cardCode: string;
  name: string;
  cardType: CardType;
  slug: string;
  allowedModes: AllowedDestinationMode[];
  status: 'Created' | 'Available';
}

export interface CsvImportError {
  rowNumber: number;
  cardCode: string;
  reason: string;
}

export interface CsvParseResult {
  validRows: CsvImportRowInput[];
  errors: CsvImportError[];
  totalRows: number;
}

export const CSV_TEMPLATE_CONTENT = [
  'cardCode,name,cardType,slug,allowedModes,status',
  'NFC-2026-1001,Executive Metal Card 1001,metal_nfc,,direct_url|digital_profile,Available',
  'NFC-2026-1002,Standard PVC Card 1002,standard_nfc,,direct_url|digital_profile,Available',
  'QR-2026-1003,Countertop Review Stand 1003,qr_stand,,direct_url,Available',
].join('\n');

export function parseAndValidateCardsCsv(
  csvText: string,
  existingCardCodes: Set<string>,
  existingSlugs: Set<string>,
  maxRows = 1000
): CsvParseResult {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    return { validRows: [], errors: [{ rowNumber: 1, cardCode: '', reason: 'CSV file is empty.' }], totalRows: 0 };
  }

  const headerParts = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const codeIdx = headerParts.indexOf('cardcode');
  const nameIdx = headerParts.indexOf('name');
  const typeIdx = headerParts.indexOf('cardtype');
  const slugIdx = headerParts.indexOf('slug');
  const modesIdx = headerParts.indexOf('allowedmodes');
  const statusIdx = headerParts.indexOf('status');

  if (codeIdx === -1 || nameIdx === -1) {
    return {
      validRows: [],
      errors: [{ rowNumber: 1, cardCode: '', reason: 'CSV header must contain at least cardCode and name columns.' }],
      totalRows: Math.max(0, lines.length - 1),
    };
  }

  const dataLines = lines.slice(1);
  if (dataLines.length > maxRows) {
    return {
      validRows: [],
      errors: [{ rowNumber: 1, cardCode: '', reason: `Maximum ${maxRows} rows allowed per CSV import (found ${dataLines.length}).` }],
      totalRows: dataLines.length,
    };
  }

  const seenCodes = new Set<string>();
  const seenSlugs = new Set<string>();
  const validRows: CsvImportRowInput[] = [];
  const errors: CsvImportError[] = [];

  for (let i = 0; i < dataLines.length; i++) {
    const rowNumber = i + 2;
    const cols = dataLines[i].split(',').map((c) => c.trim());
    const rawCode = (cols[codeIdx] ?? '').toUpperCase();
    const rawName = (cols[nameIdx] ?? '').trim();
    const rawType = (typeIdx >= 0 ? cols[typeIdx] : 'standard_nfc') || 'standard_nfc';
    const rawSlug = (slugIdx >= 0 ? cols[slugIdx] : '') || '';
    const rawModes = (modesIdx >= 0 ? cols[modesIdx] : 'direct_url|digital_profile') || 'direct_url|digital_profile';
    const rawStatus = (statusIdx >= 0 ? cols[statusIdx] : 'Available') || 'Available';

    if (!rawCode || !/^[A-Z0-9_-]{3,64}$/.test(rawCode)) {
      errors.push({ rowNumber, cardCode: rawCode, reason: 'Invalid cardCode (use 3-64 uppercase letters, numbers, dashes, underscores).' });
      continue;
    }

    if (seenCodes.has(rawCode) || existingCardCodes.has(rawCode)) {
      errors.push({ rowNumber, cardCode: rawCode, reason: `Duplicate cardCode "${rawCode}".` });
      continue;
    }

    if (!rawName || rawName.length > 120) {
      errors.push({ rowNumber, cardCode: rawCode, reason: 'Card name is required (1-120 chars).' });
      continue;
    }

    if (!['standard_nfc', 'metal_nfc', 'qr_stand', 'sticker_tag'].includes(rawType)) {
      errors.push({ rowNumber, cardCode: rawCode, reason: `Invalid cardType "${rawType}".` });
      continue;
    }

    let finalSlug = rawSlug;
    if (!finalSlug) {
      do {
        finalSlug = generateSecureSlug(14);
      } while (seenSlugs.has(finalSlug) || existingSlugs.has(finalSlug));
    } else {
      if (!/^[a-zA-Z0-9_-]{8,64}$/.test(finalSlug)) {
        errors.push({ rowNumber, cardCode: rawCode, reason: `Invalid slug "${finalSlug}" (8-64 URL-safe chars required).` });
        continue;
      }
      if (seenSlugs.has(finalSlug) || existingSlugs.has(finalSlug)) {
        errors.push({ rowNumber, cardCode: rawCode, reason: `Duplicate slug "${finalSlug}".` });
        continue;
      }
    }

    const parsedModes = rawModes
      .split('|')
      .map((m) => m.trim())
      .filter(
        (m): m is AllowedDestinationMode =>
          m === 'direct_url' || m === 'digital_profile' || m === 'ai_review'
      );
    const uniqueModes = Array.from(new Set(parsedModes));
    if (uniqueModes.length === 0) {
      errors.push({
        rowNumber,
        cardCode: rawCode,
        reason: 'allowedModes must include direct_url, digital_profile, and/or ai_review.',
      });
      continue;
    }

    const finalStatus = rawStatus === 'Created' ? 'Created' : 'Available';

    seenCodes.add(rawCode);
    seenSlugs.add(finalSlug);
    validRows.push({
      rowNumber,
      cardCode: rawCode,
      name: rawName,
      cardType: rawType as CardType,
      slug: finalSlug,
      allowedModes: uniqueModes,
      status: finalStatus,
    });
  }

  return { validRows, errors, totalRows: dataLines.length };
}

export function formatDateTime(ts: unknown): string {
  if (!ts) return '—';
  let date: Date | null = null;
  if (ts instanceof Date) {
    date = ts;
  } else if (typeof ts === 'string' || typeof ts === 'number') {
    date = new Date(ts);
  } else if (typeof ts === 'object' && ts !== null && 'toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
    date = (ts as { toDate: () => Date }).toDate();
  } else if (typeof ts === 'object' && ts !== null && 'seconds' in ts && typeof (ts as { seconds: number }).seconds === 'number') {
    date = new Date((ts as { seconds: number }).seconds * 1000);
  }
  if (!date || Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function toDateKey(ts: unknown): string | null {
  if (!ts) return null;
  let date: Date | null = null;
  if (ts instanceof Date) date = ts;
  else if (typeof ts === 'string' || typeof ts === 'number') date = new Date(ts);
  else if (typeof ts === 'object' && ts !== null && 'toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
    date = (ts as { toDate: () => Date }).toDate();
  } else if (typeof ts === 'object' && ts !== null && 'seconds' in ts && typeof (ts as { seconds: number }).seconds === 'number') {
    date = new Date((ts as { seconds: number }).seconds * 1000);
  }
  if (!date || Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

export interface CardDeletionSummary {
  totalCount: number;
  activeOrAssignedCount: number;
  safeCount: number;
  hasActiveImpact: boolean;
  cardCodes: string[];
}

export function summarizeCardsForDeletion(
  cards: Array<{ cardCode: string; status: CardStatus }>
): CardDeletionSummary {
  let activeOrAssignedCount = 0;
  let safeCount = 0;
  const cardCodes: string[] = [];

  for (const c of cards) {
    cardCodes.push(c.cardCode);
    if (c.status === 'Assigned' || c.status === 'Activated' || c.status === 'Change Requested') {
      activeOrAssignedCount++;
    } else {
      safeCount++;
    }
  }

  return {
    totalCount: cards.length,
    activeOrAssignedCount,
    safeCount,
    hasActiveImpact: activeOrAssignedCount > 0,
    cardCodes,
  };
}

export interface RetailerDeletionSummary {
  totalAssignedCount: number;
  unactivatedAssignedCount: number;
  activatedOrLiveCount: number;
}

export function summarizeRetailerForDeletion(
  assignedCards: Array<{ status: CardStatus }>
): RetailerDeletionSummary {
  let unactivatedAssignedCount = 0;
  let activatedOrLiveCount = 0;

  for (const c of assignedCards) {
    if (c.status === 'Assigned') {
      unactivatedAssignedCount++;
    } else if (c.status === 'Activated' || c.status === 'Change Requested') {
      activatedOrLiveCount++;
    }
  }

  return {
    totalAssignedCount: assignedCards.length,
    unactivatedAssignedCount,
    activatedOrLiveCount,
  };
}

export const REVIEW_LANGUAGES: ReviewLanguage[] = ['en', 'hi', 'mr', 'hinglish'];

export const REVIEW_LANGUAGE_LABELS: Record<ReviewLanguage, string> = {
  en: 'English',
  hi: 'हिन्दी (Hindi)',
  mr: 'मराठी (Marathi)',
  hinglish: 'Hinglish',
};

export const AI_WRITING_STYLES: AiWritingStyle[] = ['friendly', 'professional', 'concise', 'warm'];

export const AI_WRITING_STYLE_LABELS: Record<AiWritingStyle, string> = {
  friendly: 'Friendly & Natural',
  professional: 'Polite & Professional',
  concise: 'Short & Concise',
  warm: 'Warm & Appreciative',
};

export const DEFAULT_FEEDBACK_TAGS: string[] = [
  'Good Service',
  'Helpful Staff',
  'Good Quality',
  'Fast Service',
  'Clean Place',
  'Good Value',
  'Friendly Behaviour',
  'Overall Good Experience',
];

export const DEFAULT_AI_REVIEW_CONFIG: PublicAiReviewConfig & {
  dailyCardLimit: number;
  dailyGlobalLimit: number;
} = {
  enabled: true,
  businessName: '',
  logoUrl: '',
  googleReviewUrl: '',
  welcomeMessage: 'Share Your Experience',
  allowInternalReviews: true,
  allowVoiceInput: true,
  supportedLanguages: ['en', 'hi', 'mr', 'hinglish'],
  feedbackTags: [...DEFAULT_FEEDBACK_TAGS],
  writingStyle: 'friendly',
  dailyCardLimit: 30,
  dailyGlobalLimit: 500,
};

function stripControlChars(input: string): string {
  return input.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function sanitizeReviewFeedbackInput(raw: {
  rating?: unknown;
  language?: unknown;
  selectedTags?: unknown;
  voiceTranscript?: unknown;
}): {
  valid: boolean;
  rating: number;
  language: ReviewLanguage;
  selectedTags: string[];
  voiceTranscript: string;
  error?: string;
} {
  const numRating = Number(raw.rating);
  if (!Number.isInteger(numRating) || numRating < 1 || numRating > 5) {
    return {
      valid: false,
      rating: 0,
      language: 'en',
      selectedTags: [],
      voiceTranscript: '',
      error: 'Please select a star rating from 1 to 5.',
    };
  }

  const lang = typeof raw.language === 'string' && REVIEW_LANGUAGES.includes(raw.language as ReviewLanguage)
    ? (raw.language as ReviewLanguage)
    : null;
  if (!lang) {
    return {
      valid: false,
      rating: numRating,
      language: 'en',
      selectedTags: [],
      voiceTranscript: '',
      error: 'Please choose a supported review language.',
    };
  }

  const rawTags = Array.isArray(raw.selectedTags) ? raw.selectedTags : [];
  const tagSet = new Set<string>();
  for (const t of rawTags) {
    if (typeof t !== 'string') continue;
    const clean = stripControlChars(t).slice(0, 60);
    if (clean) tagSet.add(clean);
    if (tagSet.size >= 12) break;
  }

  const voiceTranscript =
    typeof raw.voiceTranscript === 'string'
      ? stripControlChars(raw.voiceTranscript).slice(0, 400)
      : '';

  return {
    valid: true,
    rating: numRating,
    language: lang,
    selectedTags: Array.from(tagSet),
    voiceTranscript,
  };
}

export function sanitizeAiReviewConfigInput(
  raw: Partial<AiReviewConfigRecord>,
  options?: { isRetailer?: boolean }
): {
  valid: boolean;
  data: Partial<AiReviewConfigRecord>;
  error?: string;
} {
  const clean: Partial<AiReviewConfigRecord> = {};

  if (typeof raw.enabled === 'boolean') {
    clean.enabled = raw.enabled;
  }

  if (typeof raw.businessName === 'string') {
    clean.businessName = stripControlChars(raw.businessName).slice(0, 120);
  }

  if (typeof raw.welcomeMessage === 'string') {
    const msg = stripControlChars(raw.welcomeMessage).slice(0, 240);
    clean.welcomeMessage = msg || DEFAULT_AI_REVIEW_CONFIG.welcomeMessage;
  }

  if (typeof raw.logoUrl === 'string') {
    const check = validateDestinationUrl(raw.logoUrl, false);
    if (!check.valid) {
      return { valid: false, data: {}, error: `Logo URL: ${check.error}` };
    }
    clean.logoUrl = check.normalizedUrl;
  }

  if (typeof raw.googleReviewUrl === 'string') {
    const check = validateDestinationUrl(raw.googleReviewUrl, false);
    if (!check.valid) {
      return { valid: false, data: {}, error: `Google Review URL: ${check.error}` };
    }
    clean.googleReviewUrl = check.normalizedUrl;
  }

  if (typeof raw.allowVoiceInput === 'boolean') {
    clean.allowVoiceInput = raw.allowVoiceInput;
  }

  if (Array.isArray(raw.supportedLanguages)) {
    const langs = Array.from(
      new Set(
        raw.supportedLanguages.filter((l): l is ReviewLanguage =>
          REVIEW_LANGUAGES.includes(l as ReviewLanguage)
        )
      )
    );
    if (langs.length === 0) {
      return { valid: false, data: {}, error: 'At least one supported language must be enabled.' };
    }
    clean.supportedLanguages = langs;
  }

  if (Array.isArray(raw.feedbackTags)) {
    const tagSet = new Set<string>();
    for (const item of raw.feedbackTags) {
      if (typeof item !== 'string') continue;
      const trimmed = stripControlChars(item).slice(0, 60);
      if (trimmed) tagSet.add(trimmed);
      if (tagSet.size >= 16) break;
    }
    if (tagSet.size === 0) {
      return { valid: false, data: {}, error: 'Please include at least one feedback tag.' };
    }
    clean.feedbackTags = Array.from(tagSet);
  }

  if (typeof raw.writingStyle === 'string') {
    if (!AI_WRITING_STYLES.includes(raw.writingStyle as AiWritingStyle)) {
      return { valid: false, data: {}, error: 'Invalid AI writing style.' };
    }
    clean.writingStyle = raw.writingStyle as AiWritingStyle;
  }

  // Owner-only fields
  if (!options?.isRetailer) {
    if (typeof raw.allowInternalReviews === 'boolean') {
      clean.allowInternalReviews = raw.allowInternalReviews;
    }
    if (raw.dailyCardLimit !== undefined) {
      const n = Number(raw.dailyCardLimit);
      if (!Number.isInteger(n) || n < 1 || n > 500) {
        return { valid: false, data: {}, error: 'Daily per-card AI limit must be between 1 and 500.' };
      }
      clean.dailyCardLimit = n;
    }
    if (raw.dailyGlobalLimit !== undefined) {
      const n = Number(raw.dailyGlobalLimit);
      if (!Number.isInteger(n) || n < 1 || n > 10000) {
        return { valid: false, data: {}, error: 'Daily global AI limit must be between 1 and 10,000.' };
      }
      clean.dailyGlobalLimit = n;
    }
  }

  return { valid: true, data: clean };
}

export function resolveEffectiveAiReviewConfig(params: {
  globalConfig?: Partial<AiReviewConfigRecord> | null;
  retailerConfig?: Partial<AiReviewConfigRecord> | null;
  cardConfig?: Partial<AiReviewConfigRecord> | null;
  cardProfile?: ProfileData | null;
  cardName?: string;
}): PublicAiReviewConfig & { dailyCardLimit: number; dailyGlobalLimit: number } {
  const g = params.globalConfig ?? {};
  const r = params.retailerConfig ?? {};
  const c = params.cardConfig ?? {};

  const pickString = (...vals: Array<string | undefined | null>): string => {
    for (const v of vals) {
      if (typeof v === 'string' && v.trim().length > 0) return v.trim();
    }
    return '';
  };

  const globalEnabled = g.enabled ?? DEFAULT_AI_REVIEW_CONFIG.enabled;
  const scopedEnabled = c.enabled ?? r.enabled ?? true;
  const enabled = Boolean(globalEnabled && scopedEnabled);

  const businessName =
    pickString(
      c.businessName,
      r.businessName,
      params.cardProfile?.businessName,
      params.cardProfile?.displayName,
      g.businessName,
      params.cardName
    ) || 'Our Business';

  const logoUrl = pickString(c.logoUrl, r.logoUrl, params.cardProfile?.avatarUrl, g.logoUrl);
  const googleReviewUrl = pickString(
    c.googleReviewUrl,
    r.googleReviewUrl,
    params.cardProfile?.googleReview,
    g.googleReviewUrl
  );
  const welcomeMessage =
    pickString(c.welcomeMessage, r.welcomeMessage, g.welcomeMessage) ||
    DEFAULT_AI_REVIEW_CONFIG.welcomeMessage;

  const supportedLanguages =
    c.supportedLanguages && c.supportedLanguages.length > 0
      ? c.supportedLanguages
      : r.supportedLanguages && r.supportedLanguages.length > 0
        ? r.supportedLanguages
        : g.supportedLanguages && g.supportedLanguages.length > 0
          ? g.supportedLanguages
          : [...DEFAULT_AI_REVIEW_CONFIG.supportedLanguages];

  const feedbackTags =
    c.feedbackTags && c.feedbackTags.length > 0
      ? c.feedbackTags
      : r.feedbackTags && r.feedbackTags.length > 0
        ? r.feedbackTags
        : g.feedbackTags && g.feedbackTags.length > 0
          ? g.feedbackTags
          : [...DEFAULT_AI_REVIEW_CONFIG.feedbackTags];

  const writingStyle =
    c.writingStyle ?? r.writingStyle ?? g.writingStyle ?? DEFAULT_AI_REVIEW_CONFIG.writingStyle;

  const allowInternalReviews =
    g.allowInternalReviews === false
      ? false
      : c.allowInternalReviews ?? r.allowInternalReviews ?? DEFAULT_AI_REVIEW_CONFIG.allowInternalReviews;

  const allowVoiceInput =
    c.allowVoiceInput ?? r.allowVoiceInput ?? g.allowVoiceInput ?? DEFAULT_AI_REVIEW_CONFIG.allowVoiceInput;

  const dailyCardLimit =
    c.dailyCardLimit ?? r.dailyCardLimit ?? g.dailyCardLimit ?? DEFAULT_AI_REVIEW_CONFIG.dailyCardLimit;
  const dailyGlobalLimit = g.dailyGlobalLimit ?? DEFAULT_AI_REVIEW_CONFIG.dailyGlobalLimit;

  return {
    enabled,
    businessName,
    logoUrl,
    googleReviewUrl,
    welcomeMessage,
    allowInternalReviews,
    allowVoiceInput,
    supportedLanguages,
    feedbackTags,
    writingStyle,
    dailyCardLimit,
    dailyGlobalLimit,
  };
}

export function buildHonestReviewPrompt(params: {
  businessName: string;
  language: ReviewLanguage;
  writingStyle: AiWritingStyle;
  rating: number;
  selectedTags: string[];
  voiceTranscript?: string;
}): { systemInstruction: string; userPrompt: string } {
  const languageDirective: Record<ReviewLanguage, string> = {
    en: 'Write in natural, everyday English.',
    hi: 'Write in natural, everyday Hindi using Devanagari script.',
    mr: 'Write in natural, everyday Marathi using Devanagari script.',
    hinglish: 'Write in natural conversational Hinglish (everyday Hindi words mixed with English in Roman script).',
  };

  const styleDirective: Record<AiWritingStyle, string> = {
    friendly: 'Tone: warm, genuine, and conversational.',
    professional: 'Tone: polite, clear, and respectful.',
    concise: 'Tone: brief and direct (1-2 short sentences).',
    warm: 'Tone: appreciative, sincere, and grounded.',
  };

  const systemInstruction = [
    'You help a real customer put their honest experience into clear words for a review draft.',
    'STRICT AUTHENTICITY RULES:',
    '1. Use ONLY facts explicitly provided in the customer input (star rating, selected tags, and customer note).',
    '2. NEVER invent visits, dates, purchases, product names, food/service items, prices, wait times, staff names, or personal anecdotes.',
    '2b. NEVER imply frequency, history, or repeat business (no "every time", "always", "again", "been coming for years"). One visit is the only thing you can assume.',
    '3. If the customer only selected a star rating with NO tags and NO note, write one natural first-person sentence (at most two short ones) that expresses ONLY that rating sentiment: warm and recommending for 4-5, fair and mixed for 3, plainly disappointed for 1-2. Invent nothing beyond the sentiment.',
    '4. Write in the customer\'s own first-person voice, as a real person would type it. Never mention the star count, a number of stars, "rating", or that this is a draft.',
    '5. Do NOT sound robotic, overly promotional, or exaggerated. No emojis, no hashtags, no review-site phrasing like "I am writing to review".',
    '6. Output ONLY the plain review text. No quotes, no bullet points, no markdown, no intro or outro.',
    languageDirective[params.language],
    styleDirective[params.writingStyle],
  ].join('\n');

  const lines = [
    `Business Name: ${params.businessName || 'this business'}`,
    `Star Rating Selected by Customer: ${params.rating} out of 5`,
    `Selected Feedback Tags: ${params.selectedTags.length > 0 ? params.selectedTags.join(', ') : '(None selected)'}`,
    `Customer Spoken/Typed Note: ${params.voiceTranscript?.trim() ? params.voiceTranscript.trim() : '(None provided)'}`,
  ];

  return {
    systemInstruction,
    userPrompt: lines.join('\n'),
  };
}

export function computeReviewAnalyticsSummary(params: {
  events: ReviewEventRecord[];
  drafts: AiReviewDraftRecord[];
  internalReviews: InternalReviewRecord[];
  cards: CardRecord[];
}): ReviewAnalyticsSummary {
  const ratingDistribution: Record<1 | 2 | 3 | 4 | 5, number> = {
    1: 0,
    2: 0,
    3: 0,
    4: 0,
    5: 0,
  };

  const cardLookup = new Map<string, CardRecord>();
  for (const c of params.cards) {
    cardLookup.set(c.id, c);
  }

  const perCard = new Map<string, CardReviewAnalyticsRow>();
  const ensureRow = (cardId: string, cardCode?: string, slug?: string, businessName?: string) => {
    let row = perCard.get(cardId);
    if (!row) {
      const card = cardLookup.get(cardId);
      row = {
        cardId,
        cardCode: cardCode || card?.cardCode || cardId,
        slug: slug || card?.slug || '',
        businessName:
          businessName ||
          card?.profileData?.businessName ||
          card?.name ||
          card?.cardCode ||
          'Card',
        visits: 0,
        generations: 0,
        internalSubmissions: 0,
        googleClicks: 0,
        averageRating: 0,
        ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
      };
      perCard.set(cardId, row);
    }
    return row;
  };

  let totalVisits = 0;
  let totalGenerations = 0;
  let totalInternalSubmissions = 0;
  let totalGoogleClicks = 0;

  for (const ev of params.events) {
    const row = ensureRow(ev.cardId, ev.cardCode, ev.slug);
    if (ev.eventType === 'page_visit') {
      totalVisits++;
      row.visits++;
    } else if (ev.eventType === 'ai_generated') {
      totalGenerations++;
      row.generations++;
    } else if (ev.eventType === 'internal_submitted') {
      totalInternalSubmissions++;
      row.internalSubmissions++;
    } else if (ev.eventType === 'google_click') {
      totalGoogleClicks++;
      row.googleClicks++;
    }
  }

  // Deduplicate ratings across internalReviews + drafts via draftId
  const seenDraftIds = new Set<string>();
  const addRating = (cardId: string, rating: number, cardCode?: string, slug?: string, businessName?: string) => {
    if (rating < 1 || rating > 5) return;
    const star = Math.round(rating) as 1 | 2 | 3 | 4 | 5;
    ratingDistribution[star]++;
    const row = ensureRow(cardId, cardCode, slug, businessName);
    row.ratingCounts[star]++;
  };

  for (const rev of params.internalReviews) {
    if (rev.draftId) seenDraftIds.add(rev.draftId);
    addRating(rev.cardId, rev.rating, rev.cardCode, rev.slug, rev.businessName);
  }

  for (const d of params.drafts) {
    if (seenDraftIds.has(d.id)) continue;
    addRating(d.cardId, d.rating, d.cardCode, d.slug);
  }

  let totalRatedSum = 0;
  let totalRatedCount = 0;
  for (const star of [1, 2, 3, 4, 5] as const) {
    totalRatedSum += star * ratingDistribution[star];
    totalRatedCount += ratingDistribution[star];
  }

  for (const row of perCard.values()) {
    let sum = 0;
    let count = 0;
    for (const star of [1, 2, 3, 4, 5] as const) {
      sum += star * row.ratingCounts[star];
      count += row.ratingCounts[star];
    }
    row.averageRating = count > 0 ? Number((sum / count).toFixed(2)) : 0;
  }

  const cardBreakdown = Array.from(perCard.values()).sort(
    (a, b) =>
      b.visits + b.internalSubmissions + b.googleClicks -
      (a.visits + a.internalSubmissions + a.googleClicks)
  );

  return {
    totalVisits,
    totalGenerations,
    totalInternalSubmissions,
    totalGoogleClicks,
    averageRating: totalRatedCount > 0 ? Number((totalRatedSum / totalRatedCount).toFixed(2)) : 0,
    ratingDistribution,
    cardBreakdown,
  };
}

// ============================================================================
// BULK CARD PRODUCTION, PRINTING BATCHES, VERIFICATION & DESTINATION CSV
// ============================================================================

export const CARD_PRINTING_STATUS_ORDER: CardPrintingStatus[] = [
  'unbatched',
  'in_batch',
  'print_files_generated',
  'downloaded',
  'sent_to_printer',
  'printing',
  'printed',
  'qc_passed',
  'ready',
];

export const CARD_PRINTING_STATUS_LABELS: Record<CardPrintingStatus, string> = {
  unbatched: 'Not Printed / Unbatched',
  in_batch: 'In Printing Batch',
  print_files_generated: 'Print Files Generated',
  downloaded: 'Files Downloaded',
  sent_to_printer: 'Sent to Printing Company',
  printing: 'Printing In Progress',
  printed: 'Printed',
  qc_passed: 'Quality Check Passed',
  ready: 'Ready for Distribution',
};

export const PRINTING_WORKFLOW_STAGES: Array<{
  stage: PrintingWorkflowStage;
  label: string;
  description: string;
}> = [
  { stage: 'cards_created', label: '1. Cards Created', description: 'Unique Card IDs and permanent /c/:slug URLs generated.' },
  { stage: 'cards_selected', label: '2. Cards Selected', description: 'Target cards chosen from inventory filters.' },
  { stage: 'printing_batch_created', label: '3. Printing Batch Created', description: 'Batch code assigned and cards locked to sequence order.' },
  { stage: 'print_files_generated', label: '4. Print Files Generated', description: 'Pre-export verification passed; PDF/CSV/QR renders built.' },
  { stage: 'files_downloaded', label: '5. Files Downloaded', description: 'Print package downloaded (does NOT mark cards as Printed).' },
  { stage: 'sent_to_printing_company', label: '6. Sent to Printing Company', description: 'Handed off to physical card vendor.' },
  { stage: 'printing_in_progress', label: '7. Printing In Progress', description: 'Vendor actively producing cards.' },
  { stage: 'printing_completed', label: '8. Printing Completed', description: 'Physical production finished by vendor.' },
  { stage: 'quality_check_completed', label: '9. Quality Check Completed', description: 'Sample QR scans & NFC NDEF URL checks verified.' },
  { stage: 'cards_ready_for_distribution', label: '10. Cards Ready for Distribution', description: 'Approved for retailer allocation and customer activation.' },
];

export const PRINTING_STAGE_LABELS: Record<PrintingWorkflowStage, string> = Object.fromEntries(
  PRINTING_WORKFLOW_STAGES.map((s) => [s.stage, s.label])
) as Record<PrintingWorkflowStage, string>;

export function workflowStageToCardPrintingStatus(stage: PrintingWorkflowStage): CardPrintingStatus {
  switch (stage) {
    case 'cards_created':
    case 'cards_selected':
      return 'unbatched';
    case 'printing_batch_created':
      return 'in_batch';
    case 'print_files_generated':
      return 'print_files_generated';
    case 'files_downloaded':
      return 'downloaded';
    case 'sent_to_printing_company':
      return 'sent_to_printer';
    case 'printing_in_progress':
      return 'printing';
    case 'printing_completed':
      return 'printed';
    case 'quality_check_completed':
      return 'qc_passed';
    case 'cards_ready_for_distribution':
      return 'ready';
  }
}

export function generateNextBatchCode(existingBatchCodes: string[], year = new Date().getFullYear()): string {
  const prefix = `PRINT-BATCH-${year}-`;
  let maxSeq = 0;
  for (const code of existingBatchCodes) {
    if (typeof code !== 'string') continue;
    const upper = code.trim().toUpperCase();
    if (!upper.startsWith(prefix)) continue;
    const suffix = upper.slice(prefix.length);
    const num = Number.parseInt(suffix, 10);
    if (Number.isFinite(num) && num > maxSeq) {
      maxSeq = num;
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(3, '0')}`;
}

export function generateBatchCardInputs(options: {
  count: number;
  baseName: string;
  codePrefix: string;
  singleCustomCode?: string;
  cardType: CardType;
  allowedModes: AllowedDestinationMode[];
  status: 'Created' | 'Available';
  existingCardCodes: Set<string>;
  existingSlugs: Set<string>;
}): Array<{
  cardCode: string;
  slug: string;
  name: string;
  cardType: CardType;
  allowedModes: AllowedDestinationMode[];
  status: 'Created' | 'Available';
}> {
  const clampedCount = Math.max(1, Math.min(1000, Math.floor(Number(options.count) || 1)));
  const cleanPrefix = (options.codePrefix || 'NFC').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') || 'NFC';
  const cleanName = (options.baseName || 'Enterprise NFC Card').trim().slice(0, 105) || 'Enterprise NFC Card';
  const modes: AllowedDestinationMode[] =
    options.allowedModes.length > 0 ? Array.from(new Set(options.allowedModes)) : ['direct_url'];

  const usedCodes = new Set(Array.from(options.existingCardCodes).map((c) => c.toUpperCase()));
  const usedSlugs = new Set(options.existingSlugs);
  const results: Array<{
    cardCode: string;
    slug: string;
    name: string;
    cardType: CardType;
    allowedModes: AllowedDestinationMode[];
    status: 'Created' | 'Available';
  }> = [];

  for (let i = 0; i < clampedCount; i++) {
    let code =
      clampedCount === 1 && options.singleCustomCode?.trim()
        ? options.singleCustomCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '')
        : generateCardCode(cleanPrefix);
    while (!code || code.length < 3 || usedCodes.has(code)) {
      code = generateCardCode(cleanPrefix);
    }
    usedCodes.add(code);

    let slug = generateSecureSlug(14);
    while (usedSlugs.has(slug)) {
      slug = generateSecureSlug(14);
    }
    usedSlugs.add(slug);

    results.push({
      cardCode: code.slice(0, 64),
      slug,
      name: clampedCount === 1 ? cleanName.slice(0, 120) : `${cleanName} #${String(i + 1).padStart(4, '0')}`.slice(0, 120),
      cardType: options.cardType,
      allowedModes: modes,
      status: options.status,
    });
  }

  return results;
}

export function getDeterministicQrFilename(cardCode: string, sequenceNumber: number): string {
  const safeCode = cardCode.trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '-');
  const seq = String(Math.max(1, sequenceNumber)).padStart(4, '0');
  return `${seq}_${safeCode}.png`;
}

export function buildNfcCardUrl(baseUrl: string, slug: string): string {
  return `${buildPermanentCardUrl(baseUrl, slug)}?src=nfc`;
}

export function verifyPrintingBatchCards(
  cards: CardRecord[],
  baseUrl: string,
  expectedCount?: number
): PrintingVerificationResult {
  const errors: string[] = [];
  if (!Array.isArray(cards) || cards.length === 0) {
    return {
      valid: false,
      uniqueCardCount: 0,
      errors: ['No cards are selected for this printing batch.'],
      verifiedItems: [],
    };
  }

  if (typeof expectedCount === 'number' && expectedCount !== cards.length) {
    errors.push(`Card count mismatch: expected ${expectedCount} cards, received ${cards.length}.`);
  }

  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  if (!cleanBase || !/^https?:\/\/[^/\s]+/i.test(cleanBase)) {
    errors.push('A valid canonical domain URL (https://...) is required before generating print files.');
  }

  const seenIds = new Set<string>();
  const seenCodes = new Set<string>();
  const seenSlugs = new Set<string>();
  const seenUrls = new Set<string>();
  const seenFilenames = new Set<string>();
  const verifiedItems: PrintingVerificationResult['verifiedItems'] = [];

  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    const sequenceNumber = i + 1;

    if (!card.id || seenIds.has(card.id)) {
      errors.push(`Duplicate or missing internal card ID at position #${sequenceNumber}.`);
      continue;
    }
    seenIds.add(card.id);

    const cardCode = (card.cardCode || '').trim().toUpperCase();
    if (!cardCode || !/^[A-Z0-9_-]{3,64}$/.test(cardCode)) {
      errors.push(`Invalid Card ID "${card.cardCode}" at position #${sequenceNumber}.`);
      continue;
    }
    if (seenCodes.has(cardCode)) {
      errors.push(`Duplicate Card ID "${cardCode}" detected in batch.`);
      continue;
    }
    seenCodes.add(cardCode);

    const slug = (card.slug || '').trim();
    if (!slug || !/^[a-zA-Z0-9_-]{8,64}$/.test(slug)) {
      errors.push(`Invalid or missing permanent slug for ${cardCode}.`);
      continue;
    }
    if (seenSlugs.has(slug)) {
      errors.push(`Duplicate slug "${slug}" detected on ${cardCode}. Never print shared QR codes.`);
      continue;
    }
    seenSlugs.add(slug);

    const permanentUrl = buildPermanentCardUrl(cleanBase || 'https://example.com', slug);
    if (seenUrls.has(permanentUrl)) {
      errors.push(`Duplicate permanent QR URL "${permanentUrl}" detected on ${cardCode}.`);
      continue;
    }
    seenUrls.add(permanentUrl);

    const qrFilename = getDeterministicQrFilename(cardCode, sequenceNumber);
    if (seenFilenames.has(qrFilename)) {
      errors.push(`Duplicate deterministic QR filename "${qrFilename}".`);
      continue;
    }
    seenFilenames.add(qrFilename);

    verifiedItems.push({
      cardId: card.id,
      cardCode,
      slug,
      cardName: card.name,
      cardType: card.cardType,
      sequenceNumber,
      permanentUrl,
      nfcUrl: buildNfcCardUrl(cleanBase || 'https://example.com', slug),
      qrFilename,
      printingStatus: card.printingStatus || 'unbatched',
    });
  }

  if (verifiedItems.length !== cards.length && errors.length === 0) {
    errors.push('Verification mismatch between selected cards and verified export items.');
  }

  return {
    valid: errors.length === 0 && verifiedItems.length === cards.length,
    uniqueCardCount: verifiedItems.length,
    errors,
    verifiedItems,
  };
}

function escapeCsvCell(val: string | number | undefined | null): string {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildPrintingMappingCsv(
  batch: Pick<PrintingBatchRecord, 'batchCode' | 'workflowStage'>,
  items: Array<Pick<PrintingBatchCardItem, 'cardCode' | 'permanentUrl' | 'nfcUrl' | 'qrFilename' | 'sequenceNumber' | 'printingStatus'>>
): string {
  const header = 'Batch ID,Card ID,Permanent URL,NFC URL,QR Filename,QR Export Path,Sequence,Printing Status';
  const rows = [...items]
    .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
    .map((item) =>
      [
        escapeCsvCell(batch.batchCode),
        escapeCsvCell(item.cardCode),
        escapeCsvCell(item.permanentUrl),
        escapeCsvCell(item.nfcUrl),
        escapeCsvCell(item.qrFilename),
        escapeCsvCell(`qr-codes/${item.qrFilename}`),
        escapeCsvCell(String(item.sequenceNumber).padStart(4, '0')),
        escapeCsvCell(item.printingStatus || workflowStageToCardPrintingStatus(batch.workflowStage)),
      ].join(',')
    );
  return [header, ...rows].join('\n');
}

export function buildNfcMappingCsv(
  batch: Pick<PrintingBatchRecord, 'batchCode'>,
  items: Array<Pick<PrintingBatchCardItem, 'cardCode' | 'cardName' | 'permanentUrl' | 'nfcUrl' | 'sequenceNumber' | 'printingStatus'>>
): string {
  const header = 'Batch ID,Sequence,Card ID,Card Name,NDEF URI Record (NFC),Fallback QR URL,Encoding Status';
  const rows = [...items]
    .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
    .map((item) =>
      [
        escapeCsvCell(batch.batchCode),
        escapeCsvCell(String(item.sequenceNumber).padStart(4, '0')),
        escapeCsvCell(item.cardCode),
        escapeCsvCell(item.cardName),
        escapeCsvCell(item.nfcUrl),
        escapeCsvCell(item.permanentUrl),
        escapeCsvCell('Pending physical NFC NDEF programming by vendor/writer'),
      ].join(',')
    );
  return [header, ...rows].join('\n');
}

export function buildPrintingReadmeTxt(
  batch: PrintingBatchRecord,
  items: PrintingBatchCardItem[],
  layout: PrintLayoutConfig
): string {
  return [
    `QRLATER ENTERPRISE — VARIABLE-DATA PRINTING & NFC PACKAGE`,
    `==========================================================`,
    `Batch Code: ${batch.batchCode}`,
    `Batch Name: ${batch.batchName}`,
    `Printing Company: ${batch.printingCompanyName || 'Not specified'}`,
    `Total Unique Cards: ${items.length}`,
    `Reprint Batch: ${batch.isReprint ? `Yes (Original: ${batch.parentBatchCode || batch.parentBatchId || 'N/A'})` : 'No (First Print)'}`,
    `Layout Mode: ${layout.mode === 'single_per_page' ? '1 Card Per Page' : `Sheet Grid (${layout.columns} cols x ${layout.rows} rows)`}`,
    `Card Size: ${layout.cardWidthMm} mm x ${layout.cardHeightMm} mm (CR80 PVC standard = 85.6 x 54 mm)`,
    ``,
    `FILES INCLUDED IN THIS PACKAGE`,
    `------------------------------`,
    `1. print-ready-cards.pdf        -> Variable-data artwork PDF with matched Card ID + unique QR per card.`,
    `2. card-to-qr-mapping.csv       -> Master 1:1 mapping from Batch ID -> Card ID -> Permanent URL -> QR PNG file.`,
    `3. nfc-programming-mapping.csv  -> NDEF URI record list (?src=nfc) matched 1:1 to every Card ID for chip encoding.`,
    `4. qr-codes/<seq>_<CARD_ID>.png -> Individual 1024px high-resolution QR PNG images (never reused).`,
    `5. PRINTING-INSTRUCTIONS.txt    -> Vendor specifications, cut margins, and QC checklist.`,
    ``,
    `CRITICAL VARIABLE-DATA RULE`,
    `---------------------------`,
    `Every card in this package carries its OWN unique QR code and matching NFC URI.`,
    `Sequence 0001..${String(items.length).padStart(4, '0')} in the PDF matches card-to-qr-mapping.csv row-for-row.`,
    `NFC programming is NOT automatically performed by file download; encode each chip using`,
    `the exact NDEF URI in nfc-programming-mapping.csv and verify matching Card IDs during QC.`,
  ].join('\n');
}

export function buildPrintingInstructionsTxt(
  batch: PrintingBatchRecord,
  nfcInstructions: string
): string {
  return [
    `PRINTING & NFC PRODUCTION INSTRUCTIONS — ${batch.batchCode}`,
    `================================================================`,
    `Card Dimensions: ${batch.layoutConfig.cardWidthMm} mm x ${batch.layoutConfig.cardHeightMm} mm`,
    `Print Mode: ${batch.layoutConfig.mode === 'single_per_page' ? 'Individual CR80 Pages' : `${batch.layoutConfig.columns} x ${batch.layoutConfig.rows} Multi-Card Sheet`}`,
    `Margins: ${batch.layoutConfig.marginMm} mm | Card Spacing: ${batch.layoutConfig.spacingMm} mm`,
    ``,
    `OWNER / CUSTOM INSTRUCTIONS:`,
    batch.printingInstructions?.trim() || '(No additional custom printing instructions provided)',
    ``,
    `NFC CHIP ENCODING INSTRUCTIONS:`,
    nfcInstructions?.trim() || 'Write the permanent /c/<slug>?src=nfc URL as an NDEF URI record to each matched physical card.',
    ``,
    `MANDATORY PRE-SHIP QUALITY CHECK (QC):`,
    `- Scan at least 1 card from the start, middle, and end of the print run.`,
    `- Confirm printed Card ID matches the scanned /c/<slug> URL in card-to-qr-mapping.csv.`,
    `- Confirm NFC tap opens the exact same /c/<slug>?src=nfc route as the printed QR code.`,
  ].join('\n');
}

export const DESTINATION_CSV_TEMPLATE = [
  'cardCode,destinationType,directUrl,businessName,displayName,googleReviewUrl,website',
  'NFC-2026-0001,direct_url,https://example.com/menu,,,,',
  'NFC-2026-0002,ai_review,,Cafe Horizon,,https://g.page/r/example/review,',
  'NFC-2026-0003,digital_profile,,Rivera Studio,Alex Rivera,,https://riverastudio.com',
].join('\n');

export function buildDestinationMappingCsv(cards: CardRecord[], baseUrl: string): string {
  const header = 'cardCode,slug,permanentUrl,status,destinationType,directUrl,businessName,displayName,googleReviewUrl,website';
  const rows = cards.map((c) =>
    [
      escapeCsvCell(c.cardCode),
      escapeCsvCell(c.slug),
      escapeCsvCell(buildPermanentCardUrl(baseUrl, c.slug)),
      escapeCsvCell(c.status),
      escapeCsvCell(c.destinationType),
      escapeCsvCell(c.directUrl || ''),
      escapeCsvCell(c.profileData?.businessName || ''),
      escapeCsvCell(c.profileData?.displayName || ''),
      escapeCsvCell(c.profileData?.googleReview || ''),
      escapeCsvCell(c.profileData?.website || ''),
    ].join(',')
  );
  return [header, ...rows].join('\n');
}

function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export function parseAndValidateDestinationCsv(
  csvText: string,
  cardsByCode: Map<string, CardRecord>,
  maxRows = 1000
): {
  validRows: BulkDestinationCsvRow[];
  errors: CsvImportError[];
  overwriteCount: number;
  totalRows: number;
} {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    return {
      validRows: [],
      errors: [{ rowNumber: 1, cardCode: '', reason: 'Destination CSV is empty.' }],
      overwriteCount: 0,
      totalRows: 0,
    };
  }

  const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const codeIdx = headers.indexOf('cardcode');
  const modeIdx = headers.indexOf('destinationtype');
  const urlIdx = headers.indexOf('directurl');
  const bizIdx = headers.indexOf('businessname');
  const dispIdx = headers.indexOf('displayname');
  const googleIdx = headers.indexOf('googlereviewurl');
  const webIdx = headers.indexOf('website');

  if (codeIdx === -1 || modeIdx === -1) {
    return {
      validRows: [],
      errors: [{ rowNumber: 1, cardCode: '', reason: 'CSV header must include cardCode and destinationType columns.' }],
      overwriteCount: 0,
      totalRows: Math.max(0, lines.length - 1),
    };
  }

  const dataLines = lines.slice(1);
  if (dataLines.length > maxRows) {
    return {
      validRows: [],
      errors: [{ rowNumber: 1, cardCode: '', reason: `Maximum ${maxRows} rows per destination import.` }],
      overwriteCount: 0,
      totalRows: dataLines.length,
    };
  }

  const validRows: BulkDestinationCsvRow[] = [];
  const errors: CsvImportError[] = [];
  const seenCodes = new Set<string>();
  let overwriteCount = 0;

  for (let i = 0; i < dataLines.length; i++) {
    const rowNumber = i + 2;
    const cols = splitCsvLine(dataLines[i]);
    const rawCode = (cols[codeIdx] ?? '').toUpperCase();
    const rawMode = (cols[modeIdx] ?? '').trim() as AllowedDestinationMode;
    const rawDirectUrl = urlIdx >= 0 ? cols[urlIdx] ?? '' : '';
    const rawBiz = bizIdx >= 0 ? cols[bizIdx] ?? '' : '';
    const rawDisp = dispIdx >= 0 ? cols[dispIdx] ?? '' : '';
    const rawGoogle = googleIdx >= 0 ? cols[googleIdx] ?? '' : '';
    const rawWeb = webIdx >= 0 ? cols[webIdx] ?? '' : '';

    if (!rawCode) {
      errors.push({ rowNumber, cardCode: '', reason: 'Missing cardCode.' });
      continue;
    }
    if (seenCodes.has(rawCode)) {
      errors.push({ rowNumber, cardCode: rawCode, reason: `Duplicate cardCode "${rawCode}" in CSV.` });
      continue;
    }
    const existingCard = cardsByCode.get(rawCode);
    if (!existingCard) {
      errors.push({ rowNumber, cardCode: rawCode, reason: `Card "${rawCode}" does not exist in inventory.` });
      continue;
    }
    if (!['direct_url', 'digital_profile', 'ai_review'].includes(rawMode)) {
      errors.push({
        rowNumber,
        cardCode: rawCode,
        reason: `Invalid destinationType "${rawMode}" (allowed: direct_url, digital_profile, ai_review).`,
      });
      continue;
    }

    let normalizedDirectUrl = '';
    if (rawMode === 'direct_url') {
      const check = validateDestinationUrl(rawDirectUrl, true);
      if (!check.valid || !check.normalizedUrl) {
        errors.push({ rowNumber, cardCode: rawCode, reason: check.error || 'Valid directUrl required.' });
        continue;
      }
      normalizedDirectUrl = check.normalizedUrl;
    }

    let normalizedGoogle = '';
    if (rawGoogle) {
      const gCheck = validateDestinationUrl(rawGoogle, false);
      if (!gCheck.valid) {
        errors.push({ rowNumber, cardCode: rawCode, reason: `googleReviewUrl: ${gCheck.error}` });
        continue;
      }
      normalizedGoogle = gCheck.normalizedUrl;
    }

    let normalizedWeb = '';
    if (rawWeb) {
      const wCheck = validateDestinationUrl(rawWeb, false);
      if (!wCheck.valid) {
        errors.push({ rowNumber, cardCode: rawCode, reason: `website: ${wCheck.error}` });
        continue;
      }
      normalizedWeb = wCheck.normalizedUrl;
    }

    const isOverwrite = existingCard.destinationType !== 'none';
    if (isOverwrite) overwriteCount++;
    seenCodes.add(rawCode);

    validRows.push({
      rowNumber,
      cardId: existingCard.id,
      cardCode: rawCode,
      destinationType: rawMode,
      directUrl: normalizedDirectUrl,
      businessName: rawBiz.slice(0, 120),
      displayName: rawDisp.slice(0, 120),
      googleReviewUrl: normalizedGoogle,
      website: normalizedWeb,
      isOverwrite,
    });
  }

  return { validRows, errors, overwriteCount, totalRows: dataLines.length };
}




