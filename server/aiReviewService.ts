import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { AiWritingStyle, ReviewLanguage } from '../src/types/platform.ts';
import { buildHonestReviewPrompt } from '../src/shared/validation.ts';
import { HttpServiceError } from './supabaseVerify.ts';

// The flash-lite model answers review drafts in well under a second; the larger
// flash model is kept only as a fallback because its latency is unpredictable.
const GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_FALLBACK_MODEL = 'gemini-3.5-flash';

// Hard per-attempt budget so a slow model never blocks the customer screen.
const PRIMARY_TIMEOUT_MS = 4500;
const FALLBACK_TIMEOUT_MS = 6000;

// Short-lived dedupe cache: identical customer inputs within a few minutes reuse
// the same draft instead of paying for another generation.
const DRAFT_CACHE_TTL_MS = 5 * 60 * 1000;
const DRAFT_CACHE_MAX_ENTRIES = 200;
const draftCache = new Map<string, { text: string; modelName: string; expiresAt: number }>();

function readDraftCache(key: string): { text: string; modelName: string } | null {
  const hit = draftCache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    draftCache.delete(key);
    return null;
  }
  return { text: hit.text, modelName: hit.modelName };
}

function writeDraftCache(key: string, text: string, modelName: string): void {
  if (draftCache.size >= DRAFT_CACHE_MAX_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of draftCache) {
      if (v.expiresAt <= now) draftCache.delete(k);
    }
    if (draftCache.size >= DRAFT_CACHE_MAX_ENTRIES) {
      const oldest = draftCache.keys().next().value;
      if (oldest) draftCache.delete(oldest);
    }
  }
  draftCache.set(key, { text, modelName, expiresAt: Date.now() + DRAFT_CACHE_TTL_MS });
}

function cleanGeneratedReviewText(raw: string): string {
  let text = raw.trim();
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    text = text.slice(1, -1).trim();
  }
  return text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').slice(0, 1200).trim();
}

export async function generateGroundedCustomerReview(input: {
  businessName: string;
  language: ReviewLanguage;
  writingStyle: AiWritingStyle;
  rating: number;
  selectedTags: string[];
  voiceTranscript?: string;
}): Promise<{ text: string; modelName: string }> {
  const cacheKey = JSON.stringify([
    input.businessName,
    input.language,
    input.writingStyle,
    input.rating,
    input.selectedTags,
    (input.voiceTranscript || '').trim().toLowerCase(),
  ]);
  const cached = readDraftCache(cacheKey);
  if (cached) return cached;

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new HttpServiceError(
      503,
      'AI review generation is unavailable because GEMINI_API_KEY is not configured on the server.'
    );
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const { systemInstruction, userPrompt } = buildHonestReviewPrompt(input);

  const generateWithModel = async (model: string, timeoutMs: number): Promise<string> => {
    const response = await ai.models.generateContent({
      model,
      contents: userPrompt,
      config: {
        systemInstruction,
        // Minimal thinking + a tight output cap keeps the draft at 1-2 seconds.
        thinkingConfig: {
          thinkingLevel: ThinkingLevel.MINIMAL,
        },
        temperature: 0.75,
        maxOutputTokens: 220,
        abortSignal: AbortSignal.timeout(timeoutMs),
      },
    });

    const cleaned = cleanGeneratedReviewText(response.text || '');
    if (!cleaned || cleaned.length < 4) {
      throw new HttpServiceError(502, 'The AI service returned an empty review draft. Please try again.');
    }
    return cleaned;
  };

  try {
    for (const [model, timeoutMs] of [
      [GEMINI_MODEL, PRIMARY_TIMEOUT_MS],
      [GEMINI_FALLBACK_MODEL, FALLBACK_TIMEOUT_MS],
    ] as const) {
      try {
        const text = await generateWithModel(model, timeoutMs);
        writeDraftCache(cacheKey, text, model);
        return { text, modelName: model };
      } catch (attemptErr) {
        if (attemptErr instanceof HttpServiceError && attemptErr.status === 502) {
          throw attemptErr;
        }
        if (model === GEMINI_FALLBACK_MODEL) {
          throw attemptErr;
        }
      }
    }
    throw new HttpServiceError(502, 'AI review generation failed.');
  } catch (err) {
    if (err instanceof HttpServiceError) {
      throw err;
    }
    const message = err instanceof Error ? err.message : 'Unable to generate review draft.';
    const lower = message.toLowerCase();
    if (lower.includes('429') || lower.includes('quota') || lower.includes('rate limit')) {
      throw new HttpServiceError(429, 'AI review service is busy right now. Please try again shortly.');
    }
    if (lower.includes('api key') || lower.includes('permission') || lower.includes('401') || lower.includes('403')) {
      throw new HttpServiceError(503, 'Server GEMINI_API_KEY was rejected by the Gemini API.');
    }
    if (lower.includes('abort') || lower.includes('timeout') || lower.includes('timed out')) {
      throw new HttpServiceError(504, 'AI draft took too long. Your review text is ready to edit below.');
    }
    throw new HttpServiceError(502, `AI review generation failed: ${message.slice(0, 180)}`);
  }
}
