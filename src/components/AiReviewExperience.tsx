import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  Mic,
  MicOff,
  RefreshCw,
  Send,
  Sparkles,
  Star,
} from 'lucide-react';
import type { PublicCardPayload, ReviewLanguage } from '../types/platform.ts';
import {
  DEFAULT_AI_REVIEW_CONFIG,
  REVIEW_LANGUAGE_LABELS,
  validateDestinationUrl,
} from '../shared/validation.ts';
import {
  generatePublicAiReview,
  submitPublicInternalReview,
  trackPublicGoogleReviewClick,
  trackPublicReviewVisit,
} from '../lib/publicReviewApi.ts';

interface AiReviewExperienceProps {
  slug: string;
  card: PublicCardPayload;
}

type SpeechRecognitionCtor = new () => {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

const RATING_LABELS: Record<number, string> = {
  1: 'Very dissatisfied',
  2: 'Needs improvement',
  3: 'Okay / average',
  4: 'Good experience',
  5: 'Excellent experience',
};

const SPEECH_LANG_MAP: Record<ReviewLanguage, string> = {
  en: 'en-IN',
  hi: 'hi-IN',
  mr: 'mr-IN',
  hinglish: 'en-IN',
};

export function AiReviewExperience({ slug, card }: AiReviewExperienceProps) {
  const config = useMemo(() => {
    const raw = card.aiReviewConfig;
    const googleUrl = raw?.googleReviewUrl || card.profileData?.googleReview || '';
    const logoUrl = raw?.logoUrl || card.profileData?.avatarUrl || '';
    const businessName =
      raw?.businessName ||
      card.profileData?.businessName ||
      card.profileData?.displayName ||
      card.cardName ||
      'Our Business';

    return {
      enabled: raw?.enabled ?? true,
      businessName,
      logoUrl,
      googleReviewUrl: googleUrl,
      welcomeMessage: raw?.welcomeMessage || DEFAULT_AI_REVIEW_CONFIG.welcomeMessage,
      allowInternalReviews: raw?.allowInternalReviews ?? true,
      allowVoiceInput: raw?.allowVoiceInput ?? true,
      supportedLanguages:
        raw?.supportedLanguages && raw.supportedLanguages.length > 0
          ? raw.supportedLanguages
          : DEFAULT_AI_REVIEW_CONFIG.supportedLanguages,
      feedbackTags:
        raw?.feedbackTags && raw.feedbackTags.length > 0
          ? raw.feedbackTags
          : DEFAULT_AI_REVIEW_CONFIG.feedbackTags,
      writingStyle: raw?.writingStyle || 'friendly',
    };
  }, [card]);

  // The configured Google review destination, validated. Never rewritten to an
  // in-app path: the customer must land on the business's real Google listing.
  const safeGoogleUrl = useMemo(() => {
    if (!config.googleReviewUrl) return '';
    const check = validateDestinationUrl(config.googleReviewUrl, true);
    return check.valid ? check.normalizedUrl : '';
  }, [config.googleReviewUrl]);

  const [language, setLanguage] = useState<ReviewLanguage>(config.supportedLanguages[0] || 'en');
  const [rating, setRating] = useState<number>(0);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [note, setNote] = useState('');

  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [reviewText, setReviewText] = useState('');
  const [draftId, setDraftId] = useState('');
  const [aiPolished, setAiPolished] = useState(false);
  const [lastKey, setLastKey] = useState('');

  const [copied, setCopied] = useState(false);
  const [copyHint, setCopyHint] = useState<string | null>(null);
  const [googleOpened, setGoogleOpened] = useState(false);

  const [showPrivate, setShowPrivate] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [isListening, setIsListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const recognitionRef = useRef<InstanceType<SpeechRecognitionCtor> | null>(null);
  const reviewBlockRef = useRef<HTMLDivElement | null>(null);

  const visitTrackedRef = useRef(false);
  const cacheRef = useRef<Map<string, { text: string; draftId: string }>>(new Map());
  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const debounceRef = useRef<number | null>(null);
  const userEditedRef = useRef(false);

  useEffect(() => {
    if (visitTrackedRef.current || !config.enabled) return;
    visitTrackedRef.current = true;
    void trackPublicReviewVisit(slug);
  }, [slug, config.enabled]);

  // In-app browsers often replace the page when the Google link opens. Keep the
  // customer's work so returning to the link restores their draft instantly.
  const storageKey = `qrlater:review:${slug}`;
  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem(storageKey);
      if (!raw) return;
      const saved = JSON.parse(raw) as {
        rating?: number;
        tags?: string[];
        note?: string;
        text?: string;
        language?: ReviewLanguage;
      };
      if (saved.language && config.supportedLanguages.includes(saved.language)) {
        setLanguage(saved.language);
      }
      if (typeof saved.rating === 'number' && saved.rating >= 1 && saved.rating <= 5) {
        setRating(saved.rating);
        if (Array.isArray(saved.tags)) setSelectedTags(saved.tags);
        if (typeof saved.note === 'string') setNote(saved.note);
        if (typeof saved.text === 'string' && saved.text.trim()) {
          setReviewText(saved.text);
          setAiPolished(true);
          userEditedRef.current = true;
        }
      }
    } catch {
      // Storage can be unavailable in private modes; ignore.
    }
  }, [config.supportedLanguages, storageKey]);

  useEffect(() => {
    if (!rating) return;
    try {
      window.sessionStorage.setItem(
        storageKey,
        JSON.stringify({ rating, tags: selectedTags, note, text: reviewText, language })
      );
    } catch {
      // Ignore quota/private-mode failures.
    }
  }, [language, note, rating, reviewText, selectedTags, storageKey]);

  useEffect(() => {
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore cleanup errors
      }
    };
  }, []);

  const speechRecCtor: SpeechRecognitionCtor | null = useMemo(() => {
    if (typeof window === 'undefined') return null;
    const w = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    return w.SpeechRecognition || w.webkitSpeechRecognition || null;
  }, []);

  const runGeneration = useCallback(
    async (params: { rating: number; tags: string[]; noteText?: string; lang?: ReviewLanguage }) => {
      const effectiveRating = params.rating;
      const effectiveTags = params.tags;
      const effectiveLang = params.lang || language;
      if (effectiveRating < 1 || effectiveRating > 5) return;

      const key = `${effectiveLang}|${effectiveRating}|${[...effectiveTags].sort().join(',')}`;
      const cached = cacheRef.current.get(key);
      if (cached) {
        abortRef.current?.abort();
        requestSeqRef.current += 1;
        setGenerating(false);
        setGenError(null);
        if (!userEditedRef.current) {
          setReviewText(cached.text);
          setAiPolished(true);
          setDraftId(cached.draftId);
          setLastKey(key);
        }
        return;
      }

      // A new input signature means the previous answer is stale: cancel it and
      // ignore whatever it returns.
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++requestSeqRef.current;

      setLastKey(key);
      setGenerating(true);
      setGenError(null);
      setAiPolished(false);
      setCopyHint(null);

      try {
        const res = await generatePublicAiReview(slug, {
          rating: effectiveRating,
          language: effectiveLang,
          selectedTags: effectiveTags,
          voiceTranscript: config.allowVoiceInput ? (params.noteText ?? '') : '',
          signal: controller.signal,
        });
        if (seq !== requestSeqRef.current) return;
        cacheRef.current.set(key, { text: res.reviewText, draftId: res.draftId });
        if (!userEditedRef.current) {
          setReviewText(res.reviewText);
          setAiPolished(true);
          setDraftId(res.draftId);
        }
      } catch (err) {
        if (controller.signal.aborted || seq !== requestSeqRef.current) return;
        setGenError(
          err instanceof Error
            ? err.message
            : 'The draft service is briefly unavailable. You can write your review directly below.'
        );
      } finally {
        if (seq === requestSeqRef.current) setGenerating(false);
      }
    },
    [config.allowVoiceInput, language, slug]
  );

  const scheduleGeneration = useCallback(
    (params: { rating: number; tags: string[]; noteText?: string }) => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
      debounceRef.current = window.setTimeout(() => {
        void runGeneration(params);
      }, 420);
    },
    [runGeneration]
  );

  const handleSelectRating = (value: number) => {
    userEditedRef.current = false;
    setRating(value);
    setSubmitted(false);
    setSubmitError(null);
    setGoogleOpened(false);
    // Rating is the strongest signal: generate immediately, no debounce.
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    void runGeneration({ rating: value, tags: selectedTags, noteText: note });

    // On small screens the draft sits below the fold: bring it into view so the
    // customer sees their review appear instead of wondering what happened.
    window.requestAnimationFrame(() => {
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      reviewBlockRef.current?.scrollIntoView({
        behavior: reduceMotion ? 'auto' : 'smooth',
        block: 'nearest',
      });
    });
  };

  const toggleTag = (tag: string) => {
    userEditedRef.current = false;
    const nextTags = selectedTags.includes(tag)
      ? selectedTags.filter((t) => t !== tag)
      : [...selectedTags, tag];
    setSelectedTags(nextTags);
    if (rating > 0) scheduleGeneration({ rating, tags: nextTags, noteText: note });
  };

  const handleNoteBlur = () => {
    if (rating > 0 && note.trim()) {
      scheduleGeneration({ rating, tags: selectedTags, noteText: note });
    }
  };

  const toggleVoiceInput = () => {
    setVoiceError(null);
    if (!speechRecCtor) {
      setVoiceError('Voice dictation is not supported in this browser.');
      return;
    }
    if (isListening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setIsListening(false);
      return;
    }
    try {
      const rec = new speechRecCtor();
      rec.lang = SPEECH_LANG_MAP[language] || 'en-IN';
      rec.interimResults = false;
      rec.continuous = false;
      rec.onresult = (event) => {
        const chunks: string[] = [];
        for (let i = 0; i < event.results.length; i++) {
          const item = event.results[i]?.[0]?.transcript;
          if (item) chunks.push(item.trim());
        }
        const spoken = chunks.join(' ').trim();
        if (spoken) {
          setNote((prev) => {
            const next = (prev ? `${prev.trim()} ${spoken}` : spoken).slice(0, 300);
            if (rating > 0) scheduleGeneration({ rating, tags: selectedTags, noteText: next });
            return next;
          });
        }
      };
      rec.onerror = () => {
        setVoiceError('Could not capture voice cleanly. Try again or type a short note.');
        setIsListening(false);
      };
      rec.onend = () => setIsListening(false);
      recognitionRef.current = rec;
      setIsListening(true);
      rec.start();
    } catch {
      setVoiceError('Microphone access is unavailable in this browser.');
      setIsListening(false);
    }
  };

  const copyReviewText = useCallback(async (): Promise<boolean> => {
    const text = reviewText.trim();
    if (!text) {
      setCopyHint('Your review is empty — type a few words first.');
      return false;
    }

    const selectFallbackText = () => {
      const el = document.getElementById('customer-review-text') as HTMLTextAreaElement | null;
      if (el) {
        el.focus();
        el.select();
      }
    };

    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard-unavailable');
      const write = navigator.clipboard.writeText(text);
      // Some mobile browsers hold writeText behind a permission prompt forever.
      await Promise.race([
        write,
        new Promise<never>((_resolve, reject) => {
          window.setTimeout(() => reject(new Error('clipboard-timeout')), 1800);
        }),
      ]);
      setCopied(true);
      setCopyHint(null);
      window.setTimeout(() => setCopied(false), 2600);
      return true;
    } catch {
      selectFallbackText();
      setCopyHint('Automatic copy is blocked in this browser. Your review is selected — long-press and choose Copy.');
      return false;
    }
  }, [reviewText]);

  const handleContinueToGoogle = () => {
    setGoogleOpened(true);
    void copyReviewText();
    void trackPublicGoogleReviewClick(slug, {
      draftId: draftId || undefined,
      rating: rating > 0 ? rating : undefined,
      language,
    });
  };

  const handleSubmitPrivate = async () => {
    if (!reviewText.trim() || submitting || submitted) return;
    if (rating < 1) {
      setSubmitError('Please choose a star rating first.');
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      await submitPublicInternalReview(slug, {
        draftId: draftId || undefined,
        rating,
        language,
        selectedTags,
        reviewText: reviewText.trim(),
        honestyConfirmed: true,
      });
      setSubmitted(true);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to send your feedback.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!config.enabled) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--color-canvas)] px-4 py-10">
        <div className="animate-card-in w-full max-w-[420px] rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-sm">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-500">
            <Sparkles className="h-5 w-5" />
          </div>
          <h1 className="font-display text-[19px] font-[620] tracking-[-0.025em] text-slate-900">
            {config.businessName}
          </h1>
          <p className="mt-2 text-[13.5px] leading-relaxed text-slate-500">
            The review assistant is paused for this card. Please try again later.
          </p>
        </div>
      </div>
    );
  }

  const statusLabel = generating
    ? 'Drafting your review…'
    : genError
      ? 'Draft unavailable'
      : aiPolished
        ? 'Draft ready — edit any word'
        : 'Your review appears here';

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--color-canvas)] px-4 py-8 sm:py-12">
      {/* A single quiet radial wash keeps the page premium without cards or clutter. */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-[420px] bg-[radial-gradient(58%_100%_at_50%_0%,rgba(74,83,214,0.10),transparent_70%)]"
      />

      <main className="animate-card-in w-full max-w-[440px]">
        <div className="overflow-hidden rounded-[26px] border border-slate-200/90 bg-white shadow-[0_2px_6px_rgba(16,24,40,0.04),0_28px_60px_-32px_rgba(16,24,40,0.28)]">
          {/* Identity */}
          <div className="flex items-center gap-3 border-b border-slate-100 px-5 py-4">
            {config.logoUrl ? (
              <img
                src={config.logoUrl}
                alt=""
                className="h-10 w-10 shrink-0 rounded-[12px] border border-slate-200/80 bg-white object-cover"
              />
            ) : (
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-gradient-to-b from-indigo-500 to-indigo-700 text-[16px] font-[650] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.24)]">
                {config.businessName.slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate font-display text-[14.5px] font-[620] tracking-[-0.02em] text-slate-900">
                {config.businessName}
              </div>
              <div className="truncate text-[11.5px] text-slate-500">Verified customer review</div>
            </div>

            {config.supportedLanguages.length > 1 && (
              <label className="sr-only" htmlFor="review-language">
                Review language
              </label>
            )}
            {config.supportedLanguages.length > 1 && (
              <select
                id="review-language"
                value={language}
                onChange={(e) => {
                  const next = e.target.value as ReviewLanguage;
                  setLanguage(next);
                  if (rating > 0) void runGeneration({ rating, tags: selectedTags, noteText: note, lang: next });
                }}
                className="shrink-0 cursor-pointer rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11.5px] font-[550] text-slate-600 transition-colors hover:border-slate-300 focus:outline-none focus:ring-2 focus:ring-indigo-600/40"
              >
                {config.supportedLanguages.map((code) => (
                  <option key={code} value={code}>
                    {REVIEW_LANGUAGE_LABELS[code]}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="space-y-5 px-5 pb-6 pt-5">
            <div className="space-y-1 text-center">
              <h1 className="text-balance font-display text-[22px] font-[640] leading-[1.15] tracking-[-0.032em] text-slate-900">
                {config.welcomeMessage?.trim() || 'How was your experience?'}
              </h1>
              <p className="text-[13px] leading-relaxed text-slate-500">
                Tap a star — your review is written for you in seconds.
              </p>
            </div>

            {/* Stars */}
            <div className="space-y-2.5">
              <div
                className="flex items-center justify-center gap-1.5 sm:gap-2"
                role="group"
                aria-label="Star rating"
              >
                {[1, 2, 3, 4, 5].map((value) => {
                  const filled = value <= rating;
                  return (
                    <button
                      key={value}
                      type="button"
                      aria-label={`Rate ${value} out of 5 stars`}
                      aria-pressed={rating === value}
                      onClick={() => handleSelectRating(value)}
                      className={`press flex h-[52px] w-[52px] items-center justify-center rounded-2xl border ${
                        filled
                          ? 'border-amber-300/80 bg-amber-50 text-amber-500'
                          : 'border-slate-200 bg-slate-50/60 text-slate-300 hover:-translate-y-px hover:border-amber-200 hover:bg-amber-50/50 hover:text-amber-400'
                      }`}
                    >
                      <Star
                        className={`h-[26px] w-[26px] transition-transform duration-200 ease-apple ${
                          filled ? 'fill-amber-400 text-amber-500' : ''
                        } ${rating === value ? 'animate-star-pop' : ''}`}
                        strokeWidth={filled ? 1.5 : 1.7}
                      />
                    </button>
                  );
                })}
              </div>
              <div className="min-h-[18px] text-center" aria-live="polite">
                {rating > 0 ? (
                  <span
                    key={rating}
                    className="animate-fade-slide inline-block text-[12px] font-[600] tracking-[-0.005em] text-slate-700"
                  >
                    {RATING_LABELS[rating]}
                  </span>
                ) : (
                  <span className="text-[11.5px] text-slate-400">Tap a star to begin</span>
                )}
              </div>
            </div>

            {/* Optional tags */}
            {rating > 0 && config.feedbackTags.length > 0 && (
              <div className="animate-fade-slide space-y-2">
                <div className="type-eyebrow">What stood out? (optional)</div>
                <div className="flex flex-wrap gap-1.5">
                  {config.feedbackTags.map((tag) => {
                    const selected = selectedTags.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => toggleTag(tag)}
                        className={`press inline-flex min-h-[34px] items-center gap-1 rounded-full border px-3 py-[6px] text-[12px] font-[550] ${
                          selected
                            ? 'border-indigo-600 bg-indigo-600 text-white'
                            : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {selected && <Check className="h-3 w-3 shrink-0" strokeWidth={3} />}
                        {tag}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Optional note */}
            {rating > 0 && (
              <div className="animate-fade-slide space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="customer-note" className="type-eyebrow">
                    Add a detail (optional)
                  </label>
                  {config.allowVoiceInput && speechRecCtor && (
                    <button
                      type="button"
                      onClick={toggleVoiceInput}
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[11px] font-[550] transition-colors ${
                        isListening
                          ? 'bg-rose-50 text-rose-700'
                          : 'text-slate-500 hover:bg-slate-100 hover:text-slate-700'
                      }`}
                    >
                      {isListening ? <MicOff className="h-3 w-3" /> : <Mic className="h-3 w-3" />}
                      {isListening ? 'Stop' : 'Speak'}
                    </button>
                  )}
                </div>
                <textarea
                  id="customer-note"
                  rows={2}
                  maxLength={300}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  onBlur={handleNoteBlur}
                  placeholder="Anything true about your visit — a name, a dish, a detail."
                  className="w-full resize-none rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-[13px] leading-relaxed text-slate-900 transition-[border-color,box-shadow] duration-200 placeholder:text-slate-400 hover:border-slate-300 focus:border-indigo-500 focus:outline-none focus:ring-4 focus:ring-indigo-600/10"
                />
                {voiceError && <p className="text-[11px] text-rose-600">{voiceError}</p>}
              </div>
            )}

            {/* Review draft */}
            {rating > 0 && (
              <div ref={reviewBlockRef} className="animate-fade-slide space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="customer-review-text" className="type-eyebrow">
                    Your review
                  </label>
                  <span
                    className={`inline-flex items-center gap-1.5 text-[11px] font-[550] ${
                      genError ? 'text-amber-700' : generating ? 'text-indigo-600' : 'text-emerald-700'
                    }`}
                    aria-live="polite"
                  >
                    {generating ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : genError ? (
                      <AlertCircle className="h-3 w-3" />
                    ) : aiPolished ? (
                      <Sparkles className="h-3 w-3" />
                    ) : null}
                    {statusLabel}
                  </span>
                </div>

                <textarea
                  id="customer-review-text"
                  rows={5}
                  maxLength={1200}
                  value={reviewText}
                  onChange={(e) => {
                    userEditedRef.current = true;
                    setReviewText(e.target.value);
                  }}
                  placeholder={
                    generating
                      ? 'Writing a draft from your rating…'
                      : 'Write your honest review here.'
                  }
                  className="w-full resize-none rounded-2xl border border-slate-200 bg-slate-50/40 px-3.5 py-3 text-[14px] leading-[1.6] tracking-[-0.005em] text-slate-900 transition-[border-color,box-shadow,background-color] duration-200 placeholder:text-slate-400 hover:border-slate-300 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-4 focus:ring-indigo-600/10"
                />

                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={generating}
                    onClick={() => {
                      userEditedRef.current = false;
                      void runGeneration({ rating, tags: selectedTags, noteText: note });
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] font-[550] text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 disabled:opacity-40"
                  >
                    <RefreshCw className={`h-3 w-3 ${generating ? 'animate-spin' : ''}`} />
                    {genError ? 'Retry' : 'Regenerate'}
                  </button>
                  <span className="text-[11px] tabular-nums text-slate-400">
                    {reviewText.length}/1200
                  </span>
                </div>

                {genError && (
                  <p className="rounded-xl bg-amber-50 px-3 py-2 text-[11.5px] leading-relaxed text-amber-800">
                    {genError} You can write or edit the review above and continue.
                  </p>
                )}
              </div>
            )}

            {/* Primary action */}
            <div className="space-y-2 pt-1">
              {safeGoogleUrl ? (
                <a
                  href={safeGoogleUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={handleContinueToGoogle}
                  aria-disabled={!reviewText.trim()}
                  className={`press flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-indigo-600 text-[15px] font-[600] tracking-[-0.01em] text-white shadow-[0_1px_2px_rgba(16,24,40,0.14),0_10px_24px_-14px_rgba(74,83,214,0.9)] transition-colors hover:bg-indigo-700 ${
                    reviewText.trim() ? '' : 'pointer-events-none opacity-40'
                  }`}
                >
                  Continue to Google Review
                  <ExternalLink className="h-4 w-4" strokeWidth={2.2} />
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => void copyReviewText()}
                  className="press flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-indigo-600 text-[15px] font-[600] text-white transition-colors hover:bg-indigo-700"
                >
                  Copy my review
                  <Copy className="h-4 w-4" />
                </button>
              )}

              <div className="flex items-center justify-center gap-2">
                {safeGoogleUrl && (
                  <button
                    type="button"
                    onClick={() => void copyReviewText()}
                    className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] font-[550] text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-600" strokeWidth={3} />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        Copy review
                      </>
                    )}
                  </button>
                )}
                {!safeGoogleUrl && copied && (
                  <span className="text-[11.5px] font-[550] text-emerald-700">Copied</span>
                )}
              </div>

              {googleOpened && (
                <p className="animate-fade-slide text-center text-[11.5px] leading-relaxed text-slate-500">
                  Google opened in a new tab with your review copied. Choose your stars, paste, and post.
                </p>
              )}
              {copyHint && (
                <p className="animate-fade-slide rounded-xl bg-slate-100 px-3 py-2 text-center text-[11.5px] leading-relaxed text-slate-700">
                  {copyHint}
                </p>
              )}

              {safeGoogleUrl && (
                <p className="text-center text-[10.5px] leading-relaxed text-slate-400">
                  Google does not let apps fill in review text or stars, so yours is copied and ready to paste.
                </p>
              )}
            </div>

            {/* Private feedback — kept quiet so the page stays minimal */}
            {config.allowInternalReviews && rating > 0 && (
              <div className="border-t border-slate-100 pt-3">
                {submitted ? (
                  <div className="flex items-start gap-2 rounded-xl bg-emerald-50 px-3 py-2.5 text-[12px] text-emerald-900">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                    <span>Thank you — your feedback was sent privately to {config.businessName}.</span>
                  </div>
                ) : showPrivate ? (
                  <div className="space-y-2">
                    <button
                      type="button"
                      disabled={submitting || !reviewText.trim()}
                      onClick={() => void handleSubmitPrivate()}
                      className="press flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white text-[12.5px] font-[550] text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40"
                    >
                      {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                      {submitting ? 'Sending…' : `Send privately to ${config.businessName}`}
                    </button>
                    {submitError && <p className="text-center text-[11px] text-rose-600">{submitError}</p>}
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowPrivate(true)}
                    className="mx-auto block rounded-lg px-2 py-1 text-[11.5px] font-[500] text-slate-400 transition-colors hover:text-slate-700"
                  >
                    Prefer not to use Google? Send feedback privately
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <p className="mt-4 text-center text-[10.5px] tracking-[0.01em] text-slate-400">
          Your review stays yours — edit it freely before posting.
        </p>
      </main>
    </div>
  );
}
