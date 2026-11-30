import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  Lock,
  MessageSquareText,
  MousePointerClick,
  RefreshCw,
  Save,
  Sparkles,
  Star,
} from 'lucide-react';
import { Button } from '../../components/ui/button.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Label } from '../../components/ui/label.tsx';
import {
  fetchRetailerReviewsOverview,
  saveRetailerCardReviewConfig,
  type RetailerReviewsOverview,
} from '../../lib/platformService.ts';
import {
  AI_WRITING_STYLES,
  AI_WRITING_STYLE_LABELS,
  DEFAULT_AI_REVIEW_CONFIG,
  REVIEW_LANGUAGES,
  REVIEW_LANGUAGE_LABELS,
  formatDateTime,
} from '../../shared/validation.ts';
import type {
  AiWritingStyle,
  CardRecord,
  ReviewLanguage,
} from '../../types/platform.ts';

interface RetailerAiReviewPageProps {
  retailerId: string;
  retailerUid: string;
  onRefreshParent: () => Promise<void>;
}

interface RetailerCardFormState {
  enabled: boolean;
  businessName: string;
  logoUrl: string;
  googleReviewUrl: string;
  welcomeMessage: string;
  allowVoiceInput: boolean;
  supportedLanguages: ReviewLanguage[];
  feedbackTagsText: string;
  writingStyle: AiWritingStyle;
}

export function RetailerAiReviewPage({
  retailerId,
  retailerUid,
  onRefreshParent,
}: RetailerAiReviewPageProps) {
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<RetailerReviewsOverview | null>(null);
  const [selectedCardId, setSelectedCardId] = useState('');
  const [formState, setFormState] = useState<RetailerCardFormState>({
    enabled: true,
    businessName: '',
    logoUrl: '',
    googleReviewUrl: '',
    welcomeMessage: DEFAULT_AI_REVIEW_CONFIG.welcomeMessage,
    allowVoiceInput: true,
    supportedLanguages: [...DEFAULT_AI_REVIEW_CONFIG.supportedLanguages],
    feedbackTagsText: DEFAULT_AI_REVIEW_CONFIG.feedbackTags.join('\n'),
    writingStyle: 'friendly',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchRetailerReviewsOverview(retailerUid, retailerId);
      setOverview(data);
      setSelectedCardId((prev) => {
        if (prev && data.cards.some((c) => c.id === prev)) return prev;
        const aiCard = data.cards.find((c) => c.destinationType === 'ai_review' || c.allowedModes.includes('ai_review'));
        return aiCard?.id || data.cards[0]?.id || '';
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load AI Review dashboard.');
    } finally {
      setLoading(false);
    }
  }, [retailerId, retailerUid]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const selectedCard: CardRecord | null = useMemo(
    () => overview?.cards.find((c) => c.id === selectedCardId) || null,
    [overview, selectedCardId]
  );

  useEffect(() => {
    if (!overview || !selectedCard) return;
    const cardCfg = overview.cardConfigs.find((c) => c.scopeId === selectedCard.id);
    const retCfg = overview.retailerConfig;
    const globalCfg = overview.globalConfig;
    setFormState({
      enabled: cardCfg?.enabled ?? true,
      businessName:
        cardCfg?.businessName ||
        selectedCard.profileData?.businessName ||
        selectedCard.profileData?.displayName ||
        retCfg?.businessName ||
        '',
      logoUrl:
        cardCfg?.logoUrl ||
        selectedCard.profileData?.avatarUrl ||
        retCfg?.logoUrl ||
        '',
      googleReviewUrl:
        cardCfg?.googleReviewUrl ||
        selectedCard.profileData?.googleReview ||
        retCfg?.googleReviewUrl ||
        '',
      welcomeMessage:
        cardCfg?.welcomeMessage ||
        retCfg?.welcomeMessage ||
        globalCfg?.welcomeMessage ||
        DEFAULT_AI_REVIEW_CONFIG.welcomeMessage,
      allowVoiceInput:
        cardCfg?.allowVoiceInput ?? retCfg?.allowVoiceInput ?? true,
      supportedLanguages:
        cardCfg?.supportedLanguages && cardCfg.supportedLanguages.length > 0
          ? cardCfg.supportedLanguages
          : retCfg?.supportedLanguages && retCfg.supportedLanguages.length > 0
            ? retCfg.supportedLanguages
            : [...DEFAULT_AI_REVIEW_CONFIG.supportedLanguages],
      feedbackTagsText: (
        cardCfg?.feedbackTags && cardCfg.feedbackTags.length > 0
          ? cardCfg.feedbackTags
          : retCfg?.feedbackTags && retCfg.feedbackTags.length > 0
            ? retCfg.feedbackTags
            : DEFAULT_AI_REVIEW_CONFIG.feedbackTags
      ).join('\n'),
      writingStyle: cardCfg?.writingStyle || retCfg?.writingStyle || 'friendly',
    });
  }, [overview, selectedCard]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCard || !overview?.canConfigure) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const tags = formState.feedbackTagsText
        .split(/[\n,]/)
        .map((t) => t.trim())
        .filter(Boolean);

      await saveRetailerCardReviewConfig({
        retailerUid,
        retailerId,
        card: selectedCard,
        config: {
          enabled: formState.enabled,
          businessName: formState.businessName,
          logoUrl: formState.logoUrl,
          googleReviewUrl: formState.googleReviewUrl,
          welcomeMessage: formState.welcomeMessage,
          allowVoiceInput: formState.allowVoiceInput,
          supportedLanguages: formState.supportedLanguages,
          feedbackTags: tags,
          writingStyle: formState.writingStyle,
        },
      });
      await loadData();
      await onRefreshParent();
      setNotice(`Saved AI Review settings for card ${selectedCard.cardCode}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save card review settings.');
    } finally {
      setSaving(false);
    }
  };

  if (loading && !overview) {
    return (
      <div className="py-16 flex justify-center">
        <div className="w-8 h-8 rounded-full border-2 border-indigo-600 border-t-transparent animate-spin" />
      </div>
    );
  }

  const analytics = overview?.analytics;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="type-page-title flex items-center gap-2">
            <Sparkles className="h-6 w-6 text-indigo-600" />
            AI Review Cards
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Monitor review activity for your assigned cards and configure permitted review details.
          </p>
        </div>

        <Button type="button" variant="outline" size="sm" onClick={() => void loadData()} disabled={loading}>
          <RefreshCw className={`h-4 w-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {overview && !overview.canConfigure && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 flex items-start gap-3 text-sm text-amber-900">
          <Lock className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Configuration Managed by Owner</div>
            <div className="text-xs text-amber-800 mt-0.5">
              {!overview.globalAllows
                ? 'The platform Owner has globally locked retailer AI Review editing.'
                : 'Your account does not currently have Owner permission to edit AI Review settings. You can still view analytics for your assigned cards below.'}
            </div>
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Retailer Metrics */}
      {analytics && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Visits (Your Cards)</span>
              <Eye className="h-4 w-4 text-indigo-600" />
            </div>
            <div className="mt-2 type-stat">
              {analytics.totalVisits}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Internal Reviews</span>
              <MessageSquareText className="h-4 w-4 text-emerald-600" />
            </div>
            <div className="mt-2 type-stat">
              {analytics.totalInternalSubmissions}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Google Clicks</span>
              <MousePointerClick className="h-4 w-4 text-blue-600" />
            </div>
            <div className="mt-2 type-stat">
              {analytics.totalGoogleClicks}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Avg Rating</span>
              <Star className="h-4 w-4 text-amber-500 fill-amber-400" />
            </div>
            <div className="mt-2 type-stat">
              {analytics.averageRating > 0 ? `${analytics.averageRating} ★` : '—'}
            </div>
          </div>
        </div>
      )}

      {/* Assigned Card Configuration Form */}
      {overview && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleSave}
            className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-6 space-y-4"
          >
            <div className="space-y-1.5">
              <Label htmlFor="ret-card-select">Select Assigned Card</Label>
              <select
                id="ret-card-select"
                value={selectedCardId}
                onChange={(e) => setSelectedCardId(e.target.value)}
                className="w-full h-10 rounded-lg border border-slate-200 px-3 text-sm bg-white"
              >
                {overview.cards.length === 0 ? (
                  <option value="">No assigned cards yet</option>
                ) : (
                  overview.cards.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.cardCode} — {c.name} ({c.destinationType})
                    </option>
                  ))
                )}
              </select>
            </div>

            {selectedCard && !selectedCard.allowedModes.includes('ai_review') && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                Note: AI Review mode is not currently included in this card&apos;s Owner-permitted modes. You can prepare settings here or request a destination update after Owner enables it.
              </div>
            )}

            <fieldset disabled={!overview.canConfigure || !selectedCard} className="space-y-4 disabled:opacity-60">
              <div className="flex flex-wrap gap-5 text-sm">
                <label className="flex items-center gap-2 font-medium text-slate-800">
                  <input
                    type="checkbox"
                    checked={formState.enabled}
                    onChange={(e) => setFormState((p) => ({ ...p, enabled: e.target.checked }))}
                  />
                  Enable AI Review Page on Card
                </label>
                <label className="flex items-center gap-2 font-medium text-slate-800">
                  <input
                    type="checkbox"
                    checked={formState.allowVoiceInput}
                    onChange={(e) => setFormState((p) => ({ ...p, allowVoiceInput: e.target.checked }))}
                  />
                  Allow Voice Feedback
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="ret-bname">Business Name</Label>
                  <Input
                    id="ret-bname"
                    value={formState.businessName}
                    onChange={(e) => setFormState((p) => ({ ...p, businessName: e.target.value }))}
                    placeholder="Business Name"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ret-logo">Business Logo URL</Label>
                  <Input
                    id="ret-logo"
                    type="url"
                    value={formState.logoUrl}
                    onChange={(e) => setFormState((p) => ({ ...p, logoUrl: e.target.value }))}
                    placeholder="https://example.com/logo.png"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="ret-google">Google Review URL</Label>
                  <Input
                    id="ret-google"
                    type="url"
                    value={formState.googleReviewUrl}
                    onChange={(e) => setFormState((p) => ({ ...p, googleReviewUrl: e.target.value }))}
                    placeholder="https://g.page/r/..."
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ret-welcome">Welcome Message</Label>
                  <Input
                    id="ret-welcome"
                    value={formState.welcomeMessage}
                    onChange={(e) => setFormState((p) => ({ ...p, welcomeMessage: e.target.value }))}
                    placeholder="Share Your Experience"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ret-style">AI Writing Style</Label>
                <select
                  id="ret-style"
                  value={formState.writingStyle}
                  onChange={(e) =>
                    setFormState((p) => ({ ...p, writingStyle: e.target.value as AiWritingStyle }))
                  }
                  className="w-full h-10 rounded-lg border border-slate-200 px-3 text-sm bg-white"
                >
                  {AI_WRITING_STYLES.map((st) => (
                    <option key={st} value={st}>
                      {AI_WRITING_STYLE_LABELS[st]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <Label>Supported Languages</Label>
                <div className="flex flex-wrap gap-3 text-xs pt-1">
                  {REVIEW_LANGUAGES.map((lang) => (
                    <label key={lang} className="inline-flex items-center gap-1.5 border border-slate-200 rounded-lg px-2.5 py-1.5">
                      <input
                        type="checkbox"
                        checked={formState.supportedLanguages.includes(lang)}
                        onChange={(e) =>
                          setFormState((p) => {
                            const next = e.target.checked
                              ? Array.from(new Set([...p.supportedLanguages, lang]))
                              : p.supportedLanguages.filter((x) => x !== lang);
                            return { ...p, supportedLanguages: next.length > 0 ? next : [lang] };
                          })
                        }
                      />
                      {REVIEW_LANGUAGE_LABELS[lang]}
                    </label>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ret-tags">One-Tap Feedback Options (one per line)</Label>
                <textarea
                  id="ret-tags"
                  rows={4}
                  value={formState.feedbackTagsText}
                  onChange={(e) => setFormState((p) => ({ ...p, feedbackTagsText: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 p-3 text-sm"
                />
              </div>

              <Button
                type="submit"
                disabled={saving || !overview.canConfigure || !selectedCard}
                className="bg-indigo-600 hover:bg-indigo-700 text-white"
              >
                <Save className="h-4 w-4 mr-2" />
                {saving ? 'Saving…' : 'Save Card Review Settings'}
              </Button>
            </fieldset>
          </form>

          {/* Recent Internal Reviews for Retailer's Cards */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 h-fit">
            <h2 className="font-display font-semibold text-slate-900">
              Recent Reviews ({overview.internalReviews.length})
            </h2>
            <div className="divide-y divide-slate-100 max-h-[500px] overflow-y-auto">
              {overview.internalReviews.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">
                  No internal reviews recorded for your cards yet.
                </p>
              ) : (
                overview.internalReviews.slice(0, 40).map((rev) => (
                  <div key={rev.id} className="py-3 space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono font-semibold text-slate-800">{rev.cardCode}</span>
                      <span className="font-semibold text-amber-700">{rev.rating} ★</span>
                    </div>
                    <p className="text-xs text-slate-700 leading-relaxed">{rev.reviewText}</p>
                    <div className="text-[11px] text-slate-400">{formatDateTime(rev.createdAt)}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
