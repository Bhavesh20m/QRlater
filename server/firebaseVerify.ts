import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import type { Request } from 'express';
import type {
  AiWritingStyle,
  ProfileData,
  PublicAiReviewConfig,
  PublicCardPayload,
  ReviewLanguage,
} from '../src/types/platform.ts';
import {
  DEFAULT_AI_REVIEW_CONFIG,
  generateSecureId,
} from '../src/shared/validation.ts';

interface FirebaseAppletConfig {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId?: string;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const configPath = path.resolve(__dirname, '..', 'firebase-applet-config.json');

const firebaseConfig: FirebaseAppletConfig = JSON.parse(
  fs.readFileSync(configPath, 'utf8')
) as FirebaseAppletConfig;

const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });

export function getFirebaseProjectInfo(): FirebaseAppletConfig {
  return firebaseConfig;
}

function getFirestoreRestBase(): string {
  const dbId = firebaseConfig.firestoreDatabaseId || '(default)';
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    firebaseConfig.projectId
  )}/databases/${encodeURIComponent(dbId)}/documents`;
}

export async function verifyBearerToken(req: Request): Promise<DecodedIdToken | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  try {
    return await getAuth(adminApp).verifyIdToken(token);
  } catch {
    return null;
  }
}

interface FirestoreRestValue {
  stringValue?: string;
  booleanValue?: boolean;
  integerValue?: string;
  doubleValue?: number;
  timestampValue?: string;
  mapValue?: { fields?: Record<string, FirestoreRestValue> };
  arrayValue?: { values?: FirestoreRestValue[] };
}

function fromFirestoreMap(fields: Record<string, FirestoreRestValue> | undefined): ProfileData {
  if (!fields) return {};
  const result: ProfileData = {};
  const keys: Array<keyof ProfileData> = [
    'displayName',
    'businessName',
    'bio',
    'avatarUrl',
    'website',
    'instagram',
    'linkedin',
    'whatsapp',
    'googleReview',
    'emailPublic',
    'phonePublic',
  ];
  for (const key of keys) {
    const val = fields[key]?.stringValue;
    if (typeof val === 'string' && val.trim()) {
      result[key] = val.trim();
    }
  }
  return result;
}

export async function fetchPublicCardBySlug(slug: string): Promise<PublicCardPayload | null> {
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(slug)) {
    return null;
  }
  const url = `${getFirestoreRestBase()}/publicCards/${encodeURIComponent(slug)}?key=${encodeURIComponent(
    firebaseConfig.apiKey
  )}`;

  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
  });

  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`Firestore REST error (${res.status}) reading public card.`);
  }

  const doc = (await res.json()) as { fields?: Record<string, FirestoreRestValue> };
  const f = doc.fields;
  if (!f) return null;

  const status = (f.status?.stringValue || 'Created') as PublicCardPayload['status'];
  const destinationType = (f.destinationType?.stringValue || 'none') as PublicCardPayload['destinationType'];

  return {
    slug: f.slug?.stringValue || slug,
    cardCode: f.cardCode?.stringValue || '',
    cardName: f.cardName?.stringValue || 'Smart Card',
    status,
    destinationType,
    directUrl: f.directUrl?.stringValue || undefined,
    profileData: f.profileData?.mapValue ? fromFirestoreMap(f.profileData.mapValue.fields) : undefined,
  };
}

export async function recordScanEventViaRest(input: {
  slug: string;
  cardCode: string;
  source: 'qr' | 'nfc' | 'direct_web' | 'unknown';
  userAgentType: 'mobile' | 'desktop' | 'tablet' | 'unknown';
}): Promise<void> {
  const eventId = generateSecureId('scan', 16);
  const now = new Date();
  const dateKey = now.toISOString().slice(0, 10);
  const monthKey = now.toISOString().slice(0, 7);

  const dbId = firebaseConfig.firestoreDatabaseId || '(default)';
  const docName = `projects/${firebaseConfig.projectId}/databases/${dbId}/documents/scanEvents/${eventId}`;
  const commitUrl = `${getFirestoreRestBase()}:commit?key=${encodeURIComponent(firebaseConfig.apiKey)}`;

  const res = await fetch(commitUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: docName,
            fields: {
              id: { stringValue: eventId },
              slug: { stringValue: input.slug },
              cardCode: { stringValue: input.cardCode },
              source: { stringValue: input.source },
              dateKey: { stringValue: dateKey },
              monthKey: { stringValue: monthKey },
              userAgentType: { stringValue: input.userAgentType },
            },
          },
          updateTransforms: [
            {
              fieldPath: 'createdAt',
              setToServerValue: 'REQUEST_TIME',
            },
          ],
          currentDocument: { exists: false },
        },
      ],
    }),
  });

  if (!res.ok) {
    // Non-fatal telemetry failure; never block redirect
    const text = await res.text().catch(() => '');
    console.warn('Scan event telemetry skipped:', res.status, text.slice(0, 200));
  }
}

export async function isOwnerBootstrappedInFirestore(idToken: string): Promise<boolean> {
  const url = `${getFirestoreRestBase()}/bootstrapConfig/owner`;
  const res = await fetch(url, {
    headers: {
      ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      Accept: 'application/json',
    },
  });
  return res.status === 200;
}

export async function isOwnerInFirestore(uid: string, idToken: string): Promise<boolean> {
  if (!uid || !idToken) return false;
  const url = `${getFirestoreRestBase()}/admins/${encodeURIComponent(uid)}`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${idToken}`,
      Accept: 'application/json',
    },
  });
  return res.status === 200;
}

export async function fetchPublicAiReviewBundleViaRest(slug: string): Promise<{
  cardId: string;
  retailerId?: string;
  retailerUid?: string;
  dailyCardLimit: number;
  config: PublicAiReviewConfig;
} | null> {
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(slug)) return null;
  const url = `${getFirestoreRestBase()}/publicAiReviewConfigs/${encodeURIComponent(
    slug
  )}?key=${encodeURIComponent(firebaseConfig.apiKey)}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (res.status === 404 || !res.ok) return null;

  const doc = (await res.json()) as { fields?: Record<string, FirestoreRestValue> };
  const f = doc.fields;
  if (!f) return null;

  const readStrArr = (v?: FirestoreRestValue): string[] =>
    (v?.arrayValue?.values || [])
      .map((x) => x.stringValue || '')
      .filter((s) => s.length > 0);

  const langs = readStrArr(f.supportedLanguages).filter((l): l is ReviewLanguage =>
    ['en', 'hi', 'mr', 'hinglish'].includes(l)
  );
  const tags = readStrArr(f.feedbackTags);
  const style = (f.writingStyle?.stringValue || 'friendly') as AiWritingStyle;

  return {
    cardId: f.cardId?.stringValue || slug,
    retailerId: f.retailerId?.stringValue || undefined,
    retailerUid: f.retailerUid?.stringValue || undefined,
    dailyCardLimit: Number(f.dailyCardLimit?.integerValue || f.dailyCardLimit?.doubleValue || DEFAULT_AI_REVIEW_CONFIG.dailyCardLimit),
    config: {
      enabled: f.enabled?.booleanValue ?? true,
      businessName: f.businessName?.stringValue || '',
      logoUrl: f.logoUrl?.stringValue || '',
      googleReviewUrl: f.googleReviewUrl?.stringValue || '',
      welcomeMessage: f.welcomeMessage?.stringValue || DEFAULT_AI_REVIEW_CONFIG.welcomeMessage,
      allowInternalReviews: f.allowInternalReviews?.booleanValue ?? true,
      allowVoiceInput: f.allowVoiceInput?.booleanValue ?? true,
      supportedLanguages: langs.length > 0 ? langs : [...DEFAULT_AI_REVIEW_CONFIG.supportedLanguages],
      feedbackTags: tags.length > 0 ? tags : [...DEFAULT_AI_REVIEW_CONFIG.feedbackTags],
      writingStyle: ['friendly', 'professional', 'concise', 'warm'].includes(style) ? style : 'friendly',
    },
  };
}

export async function recordReviewEventViaRest(input: {
  cardId: string;
  cardCode: string;
  slug: string;
  retailerId?: string;
  retailerUid?: string;
  eventType: 'page_visit' | 'ai_generated' | 'internal_submitted' | 'google_click';
  rating?: number;
  language?: ReviewLanguage;
  draftId?: string;
}): Promise<void> {
  const eventId = generateSecureId('rev', 16);
  const dateKey = new Date().toISOString().slice(0, 10);
  const dbId = firebaseConfig.firestoreDatabaseId || '(default)';
  const docName = `projects/${firebaseConfig.projectId}/databases/${dbId}/documents/reviewEvents/${eventId}`;
  const commitUrl = `${getFirestoreRestBase()}:commit?key=${encodeURIComponent(firebaseConfig.apiKey)}`;

  const fields: Record<string, FirestoreRestValue> = {
    id: { stringValue: eventId },
    cardId: { stringValue: input.cardId },
    cardCode: { stringValue: input.cardCode },
    slug: { stringValue: input.slug },
    eventType: { stringValue: input.eventType },
    dateKey: { stringValue: dateKey },
  };
  if (input.retailerId) fields.retailerId = { stringValue: input.retailerId };
  if (input.retailerUid) fields.retailerUid = { stringValue: input.retailerUid };
  if (typeof input.rating === 'number' && input.rating >= 1 && input.rating <= 5) {
    fields.rating = { integerValue: String(Math.round(input.rating)) };
  }
  if (input.language) fields.language = { stringValue: input.language };
  if (input.draftId) fields.draftId = { stringValue: input.draftId };

  const res = await fetch(commitUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      writes: [
        {
          update: { name: docName, fields },
          updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
          currentDocument: { exists: false },
        },
      ],
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    console.warn('Review event REST write skipped:', res.status, text.slice(0, 200));
  }
}

export async function createAiReviewDraftViaRest(input: {
  id: string;
  cardId: string;
  cardCode: string;
  slug: string;
  retailerId?: string;
  retailerUid?: string;
  language: ReviewLanguage;
  rating: number;
  selectedTags: string[];
  voiceTranscript?: string;
  generatedText: string;
  modelName: string;
}): Promise<void> {
  const dateKey = new Date().toISOString().slice(0, 10);
  const dbId = firebaseConfig.firestoreDatabaseId || '(default)';
  const docName = `projects/${firebaseConfig.projectId}/databases/${dbId}/documents/aiReviewDrafts/${input.id}`;
  const commitUrl = `${getFirestoreRestBase()}:commit?key=${encodeURIComponent(firebaseConfig.apiKey)}`;

  const fields: Record<string, FirestoreRestValue> = {
    id: { stringValue: input.id },
    cardId: { stringValue: input.cardId },
    cardCode: { stringValue: input.cardCode },
    slug: { stringValue: input.slug },
    language: { stringValue: input.language },
    rating: { integerValue: String(Math.round(input.rating)) },
    selectedTags: {
      arrayValue: {
        values: input.selectedTags.map((t) => ({ stringValue: t })),
      },
    },
    generatedText: { stringValue: input.generatedText.slice(0, 2000) },
    modelName: { stringValue: input.modelName.slice(0, 80) },
    status: { stringValue: 'draft' },
    dateKey: { stringValue: dateKey },
  };
  if (input.retailerId) fields.retailerId = { stringValue: input.retailerId };
  if (input.retailerUid) fields.retailerUid = { stringValue: input.retailerUid };
  if (input.voiceTranscript) fields.voiceTranscript = { stringValue: input.voiceTranscript.slice(0, 400) };

  const res = await fetch(commitUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      writes: [
        {
          update: { name: docName, fields },
          updateTransforms: [
            { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
          currentDocument: { exists: false },
        },
      ],
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    console.warn('AI draft REST write skipped:', res.status, text.slice(0, 200));
  }
}

export async function createInternalReviewViaRest(input: {
  id: string;
  draftId?: string;
  cardId: string;
  cardCode: string;
  slug: string;
  retailerId?: string;
  retailerUid?: string;
  businessName: string;
  language: ReviewLanguage;
  rating: number;
  selectedTags: string[];
  reviewText: string;
}): Promise<void> {
  const dbId = firebaseConfig.firestoreDatabaseId || '(default)';
  const docName = `projects/${firebaseConfig.projectId}/databases/${dbId}/documents/internalReviews/${input.id}`;
  const commitUrl = `${getFirestoreRestBase()}:commit?key=${encodeURIComponent(firebaseConfig.apiKey)}`;

  const fields: Record<string, FirestoreRestValue> = {
    id: { stringValue: input.id },
    cardId: { stringValue: input.cardId },
    cardCode: { stringValue: input.cardCode },
    slug: { stringValue: input.slug },
    businessName: { stringValue: input.businessName.slice(0, 120) },
    language: { stringValue: input.language },
    rating: { integerValue: String(Math.round(input.rating)) },
    selectedTags: {
      arrayValue: {
        values: input.selectedTags.map((t) => ({ stringValue: t })),
      },
    },
    reviewText: { stringValue: input.reviewText.slice(0, 2000) },
    customerConfirmedHonest: { booleanValue: true },
  };
  if (input.draftId) fields.draftId = { stringValue: input.draftId };
  if (input.retailerId) fields.retailerId = { stringValue: input.retailerId };
  if (input.retailerUid) fields.retailerUid = { stringValue: input.retailerUid };

  const res = await fetch(commitUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      writes: [
        {
          update: { name: docName, fields },
          updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
          currentDocument: { exists: false },
        },
      ],
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Unable to store internal review (${res.status}): ${text.slice(0, 160)}`);
  }
}


