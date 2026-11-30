import type { ReviewLanguage } from '../types/platform.ts';

/**
 * Public review endpoints only — no Firebase/Supabase SDK, no auth context.
 * Keeping these here means a customer scanning a card downloads the smallest
 * possible bundle, while the console keeps its richer service layer.
 */

export async function trackPublicReviewVisit(slug: string): Promise<void> {
  try {
    await fetch(`/api/public/reviews/${encodeURIComponent(slug)}/visit`, { method: 'POST' });
  } catch {
    // Analytics is best-effort.
  }
}

export async function generatePublicAiReview(
  slug: string,
  input: {
    rating: number;
    language: ReviewLanguage;
    selectedTags: string[];
    voiceTranscript?: string;
    signal?: AbortSignal;
  }
): Promise<{ draftId: string; reviewText: string; modelName: string; remainingCardToday: number }> {
  const { signal, ...body } = input;
  const res = await fetch(`/api/public/reviews/${encodeURIComponent(slug)}/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  const payload = (await res.json().catch(() => ({}))) as {
    draftId?: string;
    reviewText?: string;
    modelName?: string;
    remainingCardToday?: number;
    error?: string;
  };
  if (!res.ok || !payload.reviewText) {
    throw new Error(payload.error || 'Unable to generate a review draft right now.');
  }
  return {
    draftId: payload.draftId || '',
    reviewText: payload.reviewText,
    modelName: payload.modelName || '',
    remainingCardToday: payload.remainingCardToday ?? 0,
  };
}

export async function submitPublicInternalReview(
  slug: string,
  input: {
    draftId?: string;
    rating: number;
    language: ReviewLanguage;
    selectedTags: string[];
    reviewText: string;
    honestyConfirmed: boolean;
  }
): Promise<{ reviewId: string }> {
  const res = await fetch(`/api/public/reviews/${encodeURIComponent(slug)}/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const payload = (await res.json().catch(() => ({}))) as { reviewId?: string; error?: string };
  if (!res.ok || !payload.reviewId) {
    throw new Error(payload.error || 'Unable to submit your review.');
  }
  return { reviewId: payload.reviewId };
}

export async function trackPublicGoogleReviewClick(
  slug: string,
  input: { draftId?: string; rating?: number; language?: ReviewLanguage }
): Promise<void> {
  try {
    await fetch(`/api/public/reviews/${encodeURIComponent(slug)}/google-click`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  } catch {
    // Analytics is best-effort.
  }
}
