import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  Eye,
  MessageSquareText,
  MousePointerClick,
  RefreshCw,
  Save,
  Settings2,
  Shield,
  Sparkles,
  Star,
} from 'lucide-react';
import { Button } from '../../components/ui/button.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Label } from '../../components/ui/label.tsx';
import {
  ApiClientError,
  checkAiReviewSchemaHealth,
  fetchOwnerReviewsOverview,
  saveOwnerAiReviewConfig,
  savePlatformSettings,
  updateCardByOwner,
  updateRetailerAiReviewPermission,
  type OwnerReviewsOverview,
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
  AiReviewConfigRecord,
  AiReviewConfigScope,
  AiWritingStyle,
  CardRecord,
  PlatformSettingsRecord,
  ReviewLanguage,
} from '../../types/platform.ts';

interface OwnerAiReviewPageProps {
  ownerUid: string;
  onRefreshParent: () => Promise<void>;
}

interface ConfigFormState {
  enabled: boolean;
  businessName: string;
  logoUrl: string;
  googleReviewUrl: string;
  welcomeMessage: string;
  allowInternalReviews: boolean;
  allowVoiceInput: boolean;
  supportedLanguages: ReviewLanguage[];
  feedbackTagsText: string;
  writingStyle: AiWritingStyle;
  dailyCardLimit: number;
  dailyGlobalLimit: number;
}

function toFormState(cfg?: AiReviewConfigRecord | null): ConfigFormState {
  return {
    enabled: cfg?.enabled ?? DEFAULT_AI_REVIEW_CONFIG.enabled,
    businessName: cfg?.businessName ?? '',
    logoUrl: cfg?.logoUrl ?? '',
    googleReviewUrl: cfg?.googleReviewUrl ?? '',
    welcomeMessage: cfg?.welcomeMessage ?? DEFAULT_AI_REVIEW_CONFIG.welcomeMessage,
    allowInternalReviews: cfg?.allowInternalReviews ?? DEFAULT_AI_REVIEW_CONFIG.allowInternalReviews,
    allowVoiceInput: cfg?.allowVoiceInput ?? DEFAULT_AI_REVIEW_CONFIG.allowVoiceInput,
    supportedLanguages:
      cfg?.supportedLanguages && cfg.supportedLanguages.length > 0
        ? cfg.supportedLanguages
        : [...DEFAULT_AI_REVIEW_CONFIG.supportedLanguages],
    feedbackTagsText: (
      cfg?.feedbackTags && cfg.feedbackTags.length > 0
        ? cfg.feedbackTags
        : DEFAULT_AI_REVIEW_CONFIG.feedbackTags
    ).join('\n'),
    writingStyle: cfg?.writingStyle ?? DEFAULT_AI_REVIEW_CONFIG.writingStyle,
    dailyCardLimit: cfg?.dailyCardLimit ?? DEFAULT_AI_REVIEW_CONFIG.dailyCardLimit,
    dailyGlobalLimit: cfg?.dailyGlobalLimit ?? DEFAULT_AI_REVIEW_CONFIG.dailyGlobalLimit,
  };
}

const AI_REVIEW_SCHEMA_REPAIR_SQL = `-- Run this idempotent script in Supabase SQL Editor (fixes PGRST205 / missing ai_review_configs)
-- Matches supabase/migrations/004_bulk_printing_and_ai_review_ensure.sql (AI Review + Printing tables)
ALTER TABLE public.retailers ADD COLUMN IF NOT EXISTS allow_ai_review_config BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.platform_settings ADD COLUMN IF NOT EXISTS allow_retailer_ai_review_config BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS public.ai_review_configs (
  id TEXT PRIMARY KEY,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('global', 'retailer', 'card')),
  scope_id TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  business_name TEXT NOT NULL DEFAULT '',
  logo_url TEXT NOT NULL DEFAULT '',
  google_review_url TEXT NOT NULL DEFAULT '',
  welcome_message TEXT NOT NULL DEFAULT 'Share Your Experience',
  allow_internal_reviews BOOLEAN NOT NULL DEFAULT true,
  allow_voice_input BOOLEAN NOT NULL DEFAULT true,
  supported_languages TEXT[] NOT NULL DEFAULT ARRAY['en', 'hi', 'mr', 'hinglish']::TEXT[],
  feedback_tags TEXT[] NOT NULL DEFAULT ARRAY['Good Service', 'Helpful Staff', 'Good Quality', 'Fast Service', 'Clean Place', 'Good Value', 'Friendly Behaviour', 'Overall Good Experience']::TEXT[],
  writing_style TEXT NOT NULL DEFAULT 'friendly' CHECK (writing_style IN ('friendly', 'professional', 'concise', 'warm')),
  daily_card_limit INT NOT NULL DEFAULT 30 CHECK (daily_card_limit BETWEEN 1 AND 500),
  daily_global_limit INT NOT NULL DEFAULT 500 CHECK (daily_global_limit BETWEEN 1 AND 10000),
  retailer_id TEXT,
  card_id TEXT REFERENCES public.cards(id) ON DELETE CASCADE,
  updated_by_uid UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (scope_type, scope_id)
);

CREATE TABLE IF NOT EXISTS public.ai_review_drafts (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES public.cards(id) ON DELETE CASCADE,
  card_code TEXT NOT NULL,
  slug TEXT NOT NULL,
  retailer_id TEXT,
  language TEXT NOT NULL CHECK (language IN ('en', 'hi', 'mr', 'hinglish')),
  rating INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  selected_tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  voice_transcript TEXT NOT NULL DEFAULT '',
  generated_text TEXT NOT NULL,
  edited_text TEXT NOT NULL DEFAULT '',
  model_name TEXT NOT NULL DEFAULT 'gemini-4-hydrogen',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted_internal', 'clicked_google')),
  session_token TEXT NOT NULL DEFAULT '',
  date_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.internal_reviews (
  id TEXT PRIMARY KEY,
  draft_id TEXT,
  card_id TEXT NOT NULL REFERENCES public.cards(id) ON DELETE CASCADE,
  card_code TEXT NOT NULL,
  slug TEXT NOT NULL,
  retailer_id TEXT,
  business_name TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL CHECK (language IN ('en', 'hi', 'mr', 'hinglish')),
  rating INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  selected_tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  review_text TEXT NOT NULL CHECK (char_length(review_text) BETWEEN 3 AND 2000),
  customer_confirmed_honest BOOLEAN NOT NULL CHECK (customer_confirmed_honest = true),
  dedupe_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.review_events (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES public.cards(id) ON DELETE CASCADE,
  card_code TEXT NOT NULL,
  slug TEXT NOT NULL,
  retailer_id TEXT,
  event_type TEXT NOT NULL CHECK (event_type IN ('page_visit', 'ai_generated', 'internal_submitted', 'google_click')),
  rating INT CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5)),
  language TEXT,
  draft_id TEXT,
  date_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.ai_review_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_review_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.internal_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_events ENABLE ROW LEVEL SECURITY;

GRANT ALL PRIVILEGES ON public.ai_review_configs, public.ai_review_drafts, public.internal_reviews, public.review_events TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ai_review_configs, public.ai_review_drafts, public.internal_reviews, public.review_events TO authenticated;

INSERT INTO public.ai_review_configs (id, scope_type, scope_id)
VALUES ('global', 'global', 'global')
ON CONFLICT (id) DO NOTHING;

NOTIFY pgrst, 'reload schema';`;

function detectSchemaMissingError(err: unknown): { missingTables: string[] } | null {
  if (err instanceof ApiClientError && err.code === 'AI_REVIEW_SCHEMA_MISSING') {
    const tables = Array.isArray(err.details?.missingTables)
      ? (err.details?.missingTables as string[])
      : ['ai_review_configs', 'ai_review_drafts', 'internal_reviews', 'review_events'];
    return { missingTables: tables };
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  if (
    msg.includes('ai_review_configs') ||
    msg.includes('PGRST205') ||
    msg.includes('schema cache')
  ) {
    return {
      missingTables: ['ai_review_configs', 'ai_review_drafts', 'internal_reviews', 'review_events'],
    };
  }
  return null;
}

export function OwnerAiReviewPage({ ownerUid, onRefreshParent }: OwnerAiReviewPageProps) {
  const [tab, setTab] = useState<'analytics' | 'reviews' | 'config'>('analytics');
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<OwnerReviewsOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [schemaMissingInfo, setSchemaMissingInfo] = useState<{ missingTables: string[] } | null>(null);
  const [copiedSql, setCopiedSql] = useState(false);

  // Configuration scope selection
  const [scopeType, setScopeType] = useState<AiReviewConfigScope>('global');
  const [scopeId, setScopeId] = useState<string>('global');
  const [formState, setFormState] = useState<ConfigFormState>(() => toFormState(null));
  const [savingConfig, setSavingConfig] = useState(false);
  const [togglingPermissionId, setTogglingPermissionId] = useState<string | null>(null);
  const [switchingCardId, setSwitchingCardId] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchOwnerReviewsOverview();
      setOverview(data);
      setSchemaMissingInfo(null);
    } catch (err) {
      const schemaIssue = detectSchemaMissingError(err);
      if (schemaIssue) {
        setSchemaMissingInfo(schemaIssue);
      }
      setError(err instanceof Error ? err.message : 'Unable to load AI Review workspace.');
    } finally {
      setLoading(false);
    }
  }, []);

  const handleRetrySchemaHealth = async () => {
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      const health = await checkAiReviewSchemaHealth();
      if (!health.healthy) {
        setSchemaMissingInfo({ missingTables: health.missingTables });
        setError(
          `Database tables still missing from Supabase schema cache: ${health.missingTables.join(', ')}. Run the migration SQL below in Supabase SQL Editor and retry.`
        );
        return;
      }
      setSchemaMissingInfo(null);
      await loadOverview();
      setNotice('AI Review database schema verified and connected.');
    } catch (err) {
      const schemaIssue = detectSchemaMissingError(err);
      if (schemaIssue) setSchemaMissingInfo(schemaIssue);
      setError(err instanceof Error ? err.message : 'Schema health check failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleCopySql = async () => {
    try {
      await navigator.clipboard.writeText(AI_REVIEW_SCHEMA_REPAIR_SQL);
      setCopiedSql(true);
      setTimeout(() => setCopiedSql(false), 2000);
    } catch {
      setError('Unable to copy automatically; please select and copy the SQL snippet below.');
    }
  };

  const handleDownloadSql = () => {
    const blob = new Blob([AI_REVIEW_SCHEMA_REPAIR_SQL], { type: 'text/sql;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ai_review_schema_repair.sql';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  // Populate config form whenever scope or fetched configs change
  useEffect(() => {
    if (!overview) return;
    if (scopeType === 'global') {
      const match = overview.configs.find((c) => c.scopeType === 'global');
      setFormState(toFormState(match));
      return;
    }
    const targetId = scopeId.trim();
    if (!targetId) return;
    const match = overview.configs.find(
      (c) => c.scopeType === scopeType && c.scopeId === targetId
    );
    setFormState(toFormState(match));
  }, [overview, scopeType, scopeId]);

  const cardLookup = useMemo(() => {
    const map = new Map<string, CardRecord>();
    for (const c of overview?.cards || []) map.set(c.id, c);
    return map;
  }, [overview]);

  const handleScopeTypeChange = (nextType: AiReviewConfigScope) => {
    setScopeType(nextType);
    setNotice(null);
    setError(null);
    if (nextType === 'global') {
      setScopeId('global');
    } else if (nextType === 'retailer') {
      setScopeId(overview?.retailers[0]?.id || '');
    } else {
      setScopeId(overview?.cards[0]?.id || '');
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (scopeType !== 'global' && !scopeId) {
      setError(`Please select a ${scopeType} first.`);
      return;
    }
    setSavingConfig(true);
    setError(null);
    setNotice(null);
    try {
      const tags = formState.feedbackTagsText
        .split(/[\n,]/)
        .map((t) => t.trim())
        .filter(Boolean);

      await saveOwnerAiReviewConfig({
        ownerUid,
        scopeType,
        scopeId: scopeType === 'global' ? 'global' : scopeId,
        config: {
          enabled: formState.enabled,
          businessName: formState.businessName,
          logoUrl: formState.logoUrl,
          googleReviewUrl: formState.googleReviewUrl,
          welcomeMessage: formState.welcomeMessage,
          allowInternalReviews: formState.allowInternalReviews,
          allowVoiceInput: formState.allowVoiceInput,
          supportedLanguages: formState.supportedLanguages,
          feedbackTags: tags,
          writingStyle: formState.writingStyle,
          dailyCardLimit: Number(formState.dailyCardLimit),
          dailyGlobalLimit: Number(formState.dailyGlobalLimit),
        },
      });
      await loadOverview();
      setNotice(`Saved ${scopeType} AI Review configuration.`);
    } catch (err) {
      const schemaIssue = detectSchemaMissingError(err);
      if (schemaIssue) setSchemaMissingInfo(schemaIssue);
      setError(err instanceof Error ? err.message : 'Unable to save AI Review settings.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleToggleGlobalRetailerSetting = async (nextVal: boolean) => {
    if (!overview) return;
    setTogglingPermissionId('__global__');
    setError(null);
    try {
      const nextSettings: PlatformSettingsRecord = {
        ...overview.settings,
        allowRetailerAiReviewConfig: nextVal,
      };
      await savePlatformSettings({ ownerUid, settings: nextSettings });
      await loadOverview();
      await onRefreshParent();
      setNotice(
        nextVal
          ? 'Retailer AI Review configuration is now permitted globally.'
          : 'Retailer AI Review configuration has been locked globally.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update global permission.');
    } finally {
      setTogglingPermissionId(null);
    }
  };

  const handleToggleRetailerPermission = async (retailerId: string, nextVal: boolean) => {
    setTogglingPermissionId(retailerId);
    setError(null);
    try {
      await updateRetailerAiReviewPermission({
        ownerUid,
        retailerId,
        allowAiReviewConfig: nextVal,
      });
      await loadOverview();
      await onRefreshParent();
      setNotice(`Updated AI Review self-configuration permission for retailer.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update retailer permission.');
    } finally {
      setTogglingPermissionId(null);
    }
  };

  const handleSwitchCardToAiReview = async (card: CardRecord) => {
    setSwitchingCardId(card.id);
    setError(null);
    setNotice(null);
    try {
      const nextAllowedModes = Array.from(new Set([...card.allowedModes, 'ai_review'])) as CardRecord['allowedModes'];
      await updateCardByOwner({
        ownerUid,
        card,
        allowedModes: nextAllowedModes,
        destinationType: 'ai_review',
        reason: 'Enabled AI Review Experience destination',
      });
      await loadOverview();
      await onRefreshParent();
      setNotice(`Card ${card.cardCode} now opens AI Review Experience on /c/${card.slug}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to switch card destination.');
    } finally {
      setSwitchingCardId(null);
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
  const ratingDist = analytics?.ratingDistribution || { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const totalRated = Object.values(ratingDist).reduce((a, b) => a + b, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="type-page-title flex items-center gap-2">
            <Sparkles className="h-6 w-6 text-indigo-600" />
            AI Review Experience
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Configure honest AI-assisted customer reviews across cards, monitor usage limits, and inspect analytics.
          </p>
        </div>

        <Button type="button" variant="outline" size="sm" onClick={() => void loadOverview()} disabled={loading}>
          <RefreshCw className={`h-4 w-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {[
          { id: 'analytics' as const, label: 'Review Analytics', icon: BarChart3 },
          { id: 'reviews' as const, label: 'Submitted Reviews & AI Drafts', icon: MessageSquareText },
          { id: 'config' as const, label: 'Configuration & Permissions', icon: Settings2 },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`px-4 py-2 rounded-xl text-sm font-semibold flex items-center gap-2 transition-colors ${
                active
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Icon className="h-4 w-4" />
              {item.label}
            </button>
          );
        })}
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {schemaMissingInfo && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <Database className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h2 className="font-display font-semibold text-amber-950 flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4 text-amber-700" />
                  AI Review Database Migration Required (Supabase PGRST205 Fix)
                </h2>
                <p className="text-xs text-amber-900 leading-relaxed">
                  Missing tables detected in PostgREST schema cache:{' '}
                  <strong className="font-mono">{schemaMissingInfo.missingTables.join(', ')}</strong>.
                  Run <code className="font-mono">supabase/migrations/004_bulk_printing_and_ai_review_ensure.sql</code>{' '}
                  (or copy the AI Review repair SQL below) inside your Supabase SQL Editor, then click{' '}
                  <strong>Retry Schema Check</strong>.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => void handleCopySql()}>
                {copiedSql ? <Check className="h-3.5 w-3.5 mr-1.5" /> : <Copy className="h-3.5 w-3.5 mr-1.5" />}
                {copiedSql ? 'Copied SQL' : 'Copy Repair SQL'}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={handleDownloadSql}>
                <Download className="h-3.5 w-3.5 mr-1.5" />
                Download .SQL
              </Button>
              <Button
                type="button"
                size="sm"
                className="bg-amber-900 hover:bg-amber-800 text-white"
                onClick={() => void handleRetrySchemaHealth()}
                disabled={loading}
              >
                <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
                Retry Schema Check
              </Button>
            </div>
          </div>

          <pre className="max-h-48 overflow-auto rounded-lg border border-amber-200 bg-white p-3 text-[11px] font-mono text-slate-800">
            {AI_REVIEW_SCHEMA_REPAIR_SQL}
          </pre>
        </div>
      )}

      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* TAB 1: ANALYTICS */}
      {tab === 'analytics' && analytics && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Review Page Visits</span>
                <Eye className="h-4 w-4 text-indigo-600" />
              </div>
              <div className="mt-2 type-stat">
                {analytics.totalVisits}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>AI Drafts Generated</span>
                <Sparkles className="h-4 w-4 text-indigo-600" />
              </div>
              <div className="mt-2 type-stat">
                {analytics.totalGenerations}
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
                <span>Google Review Clicks</span>
                <MousePointerClick className="h-4 w-4 text-blue-600" />
              </div>
              <div className="mt-2 type-stat">
                {analytics.totalGoogleClicks}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Average Star Rating</span>
                <Star className="h-4 w-4 text-amber-500 fill-amber-400" />
              </div>
              <div className="mt-2 type-stat">
                {analytics.averageRating > 0 ? `${analytics.averageRating} ★` : '—'}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Star Distribution */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h2 className="font-display font-semibold text-slate-900">Star Rating Distribution</h2>
              <div className="space-y-2.5 pt-1">
                {([5, 4, 3, 2, 1] as const).map((star) => {
                  const count = ratingDist[star] || 0;
                  const pct = totalRated > 0 ? Math.round((count / totalRated) * 100) : 0;
                  return (
                    <div key={star} className="flex items-center gap-3 text-xs">
                      <span className="w-10 font-mono font-semibold text-slate-700">{star} ★</span>
                      <div className="flex-1 h-2.5 rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            star >= 4 ? 'bg-emerald-500' : star === 3 ? 'bg-amber-400' : 'bg-rose-400'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="w-14 text-right font-mono text-slate-600 tabular-nums">
                        {count} ({pct}%)
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Card-wise Breakdown */}
            <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200">
                <h2 className="font-display font-semibold text-slate-900">Card-Wise Review Analytics</h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold uppercase text-slate-500">
                    <tr>
                      <th className="px-4 py-3">Card</th>
                      <th className="px-4 py-3">Visits</th>
                      <th className="px-4 py-3">AI Drafts</th>
                      <th className="px-4 py-3">Internal</th>
                      <th className="px-4 py-3">Google Clicks</th>
                      <th className="px-4 py-3">Avg ★</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {analytics.cardBreakdown.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                          No AI review events recorded yet. Activate or switch a card to AI Review mode to begin collecting honest feedback.
                        </td>
                      </tr>
                    ) : (
                      analytics.cardBreakdown.map((row) => (
                        <tr key={row.cardId} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3">
                            <div className="font-mono font-semibold text-slate-900">{row.cardCode}</div>
                            <div className="text-xs text-slate-500">{row.businessName}</div>
                          </td>
                          <td className="px-4 py-3 font-mono tabular-nums">{row.visits}</td>
                          <td className="px-4 py-3 font-mono tabular-nums">{row.generations}</td>
                          <td className="px-4 py-3 font-mono tabular-nums">{row.internalSubmissions}</td>
                          <td className="px-4 py-3 font-mono tabular-nums">{row.googleClicks}</td>
                          <td className="px-4 py-3 font-mono font-semibold text-amber-600 tabular-nums">
                            {row.averageRating > 0 ? `${row.averageRating}★` : '—'}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: INTERNAL SUBMITTED REVIEWS & AI DRAFTS */}
      {tab === 'reviews' && overview && (
        <div className="space-y-6">
          {/* Submitted Internal Reviews */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="font-display font-semibold text-slate-900">
                Submitted Internal Reviews ({overview.internalReviews.length})
              </h2>
            </div>
            <div className="divide-y divide-slate-100">
              {overview.internalReviews.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                  No internal platform reviews submitted yet.
                </div>
              ) : (
                overview.internalReviews.slice(0, 100).map((rev) => (
                  <div key={rev.id} className="p-4 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-800">
                          {rev.cardCode}
                        </span>
                        <span className="text-sm font-semibold text-slate-900">{rev.businessName}</span>
                        <span className="text-xs font-semibold px-2 py-0.5 rounded bg-amber-50 text-amber-700">
                          {rev.rating} ★
                        </span>
                        <span className="text-xs text-slate-500 uppercase">{rev.language}</span>
                      </div>
                      <span className="text-xs text-slate-400">{formatDateTime(rev.createdAt)}</span>
                    </div>
                    <p className="text-sm text-slate-700 leading-relaxed">{rev.reviewText}</p>
                    {rev.selectedTags.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {rev.selectedTags.map((tag) => (
                          <span
                            key={tag}
                            className="text-[11px] px-2 py-0.5 rounded bg-indigo-50 text-indigo-700"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Generated AI Drafts Log */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="font-display font-semibold text-slate-900">
                AI Generated Review Drafts ({overview.drafts.length})
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Card</th>
                    <th className="px-4 py-3">Rating / Lang</th>
                    <th className="px-4 py-3">Generated Review</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.drafts.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                        No AI review drafts generated yet.
                      </td>
                    </tr>
                  ) : (
                    overview.drafts.slice(0, 100).map((d) => (
                      <tr key={d.id}>
                        <td className="px-4 py-3 font-mono text-xs font-semibold text-slate-900">
                          {d.cardCode}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <span className="font-semibold text-amber-700">{d.rating}★</span> ·{' '}
                          <span className="uppercase text-slate-600">{d.language}</span>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-700 max-w-md">
                          {d.editedText || d.generatedText}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 capitalize">
                            {d.status.replace('_', ' ')}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-500">{formatDateTime(d.createdAt)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: CONFIGURATION & PERMISSIONS */}
      {tab === 'config' && overview && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left Column: Scope Config Form */}
          <form
            onSubmit={handleSaveConfig}
            className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-6 space-y-5"
          >
            <div className="space-y-3 border-b border-slate-100 pb-4">
              <h2 className="font-display text-lg font-semibold text-slate-900">
                AI Review Configuration
              </h2>
              <div className="flex flex-wrap gap-2">
                {(['global', 'retailer', 'card'] as const).map((sc) => (
                  <button
                    key={sc}
                    type="button"
                    onClick={() => handleScopeTypeChange(sc)}
                    className={`px-3.5 py-2 rounded-lg text-xs font-semibold capitalize border transition-colors ${
                      scopeType === sc
                        ? 'bg-indigo-50 border-indigo-600 text-indigo-800'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {sc === 'global' ? 'Global Defaults' : sc === 'retailer' ? 'Per Retailer' : 'Per Card'}
                  </button>
                ))}
              </div>

              {scopeType === 'retailer' && (
                <div className="space-y-1">
                  <Label htmlFor="scope-retailer-select">Target Retailer</Label>
                  <select
                    id="scope-retailer-select"
                    value={scopeId}
                    onChange={(e) => setScopeId(e.target.value)}
                    className="w-full h-10 rounded-lg border border-slate-200 px-3 text-sm bg-white"
                  >
                    <option value="">Select retailer…</option>
                    {overview.retailers.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.email})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {scopeType === 'card' && (
                <div className="space-y-1">
                  <Label htmlFor="scope-card-select">Target Card</Label>
                  <select
                    id="scope-card-select"
                    value={scopeId}
                    onChange={(e) => setScopeId(e.target.value)}
                    className="w-full h-10 rounded-lg border border-slate-200 px-3 text-sm bg-white"
                  >
                    <option value="">Select card…</option>
                    {overview.cards.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.cardCode} — {c.name} ({c.destinationType})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {scopeType === 'card' && scopeId && cardLookup.get(scopeId) && (
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-700">
                  <div>
                    <strong>Active Card Mode:</strong>{' '}
                    <span className="font-mono text-indigo-800">
                      {cardLookup.get(scopeId)!.destinationType}
                    </span>
                  </div>
                  <div className="text-slate-500 mt-0.5">
                    Permanent /c/{cardLookup.get(scopeId)!.slug} URL stays identical when switching destination.
                  </div>
                </div>
                {cardLookup.get(scopeId)!.destinationType !== 'ai_review' && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={switchingCardId === scopeId}
                    className="bg-indigo-600 hover:bg-indigo-700 text-white"
                    onClick={() => void handleSwitchCardToAiReview(cardLookup.get(scopeId)!)}
                  >
                    {switchingCardId === scopeId ? 'Switching…' : 'Set Card Mode to AI Review'}
                  </Button>
                )}
              </div>
            )}

            <div className="flex flex-wrap gap-5 text-sm">
              <label className="flex items-center gap-2 font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={formState.enabled}
                  onChange={(e) => setFormState((p) => ({ ...p, enabled: e.target.checked }))}
                />
                Enable AI Review Experience
              </label>
              <label className="flex items-center gap-2 font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={formState.allowInternalReviews}
                  onChange={(e) =>
                    setFormState((p) => ({ ...p, allowInternalReviews: e.target.checked }))
                  }
                />
                Enable Internal Platform Reviews
              </label>
              <label className="flex items-center gap-2 font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={formState.allowVoiceInput}
                  onChange={(e) =>
                    setFormState((p) => ({ ...p, allowVoiceInput: e.target.checked }))
                  }
                />
                Allow Voice Speech-to-Text
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="cfg-bname">Business Display Name</Label>
                <Input
                  id="cfg-bname"
                  value={formState.businessName}
                  onChange={(e) => setFormState((p) => ({ ...p, businessName: e.target.value }))}
                  placeholder="Acme Coffee House"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cfg-logo">Business Logo URL</Label>
                <Input
                  id="cfg-logo"
                  type="url"
                  value={formState.logoUrl}
                  onChange={(e) => setFormState((p) => ({ ...p, logoUrl: e.target.value }))}
                  placeholder="https://example.com/logo.png"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="cfg-google-url">Official Google Review URL</Label>
                <Input
                  id="cfg-google-url"
                  type="url"
                  value={formState.googleReviewUrl}
                  onChange={(e) => setFormState((p) => ({ ...p, googleReviewUrl: e.target.value }))}
                  placeholder="https://g.page/r/.../review"
                />
                <p className="text-[11px] leading-relaxed text-slate-500">
                  Paste the review link from Google Business Profile → “Ask for reviews”. That link opens
                  Google&apos;s review form directly on your listing. Google does not allow any app to
                  pre-fill the stars or text, so customers get their drafted text copied and only need
                  to paste and post.
                </p>
                {/google\.[a-z.]+\/(search|maps\/search)\b/i.test(formState.googleReviewUrl) && (
                  <p className="rounded-lg bg-amber-50 px-2.5 py-2 text-[11px] leading-relaxed text-amber-800">
                    This looks like a Google search link. It lands on search results instead of the
                    review form — replace it with your “Ask for reviews” link for a one-tap review flow.
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cfg-welcome">Welcome Message</Label>
                <Input
                  id="cfg-welcome"
                  value={formState.welcomeMessage}
                  onChange={(e) => setFormState((p) => ({ ...p, welcomeMessage: e.target.value }))}
                  placeholder="Share Your Experience"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="cfg-style">AI Writing Style</Label>
                <select
                  id="cfg-style"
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
                <Label htmlFor="cfg-card-limit">Daily AI Limit / Card</Label>
                <Input
                  id="cfg-card-limit"
                  type="number"
                  min={1}
                  max={500}
                  value={formState.dailyCardLimit}
                  onChange={(e) =>
                    setFormState((p) => ({ ...p, dailyCardLimit: Number(e.target.value) || 1 }))
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cfg-global-limit">Daily Global AI Limit</Label>
                <Input
                  id="cfg-global-limit"
                  type="number"
                  min={1}
                  max={10000}
                  value={formState.dailyGlobalLimit}
                  onChange={(e) =>
                    setFormState((p) => ({ ...p, dailyGlobalLimit: Number(e.target.value) || 1 }))
                  }
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Supported Customer Languages</Label>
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
                          return {
                            ...p,
                            supportedLanguages: next.length > 0 ? next : [lang],
                          };
                        })
                      }
                    />
                    {REVIEW_LANGUAGE_LABELS[lang]}
                  </label>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="cfg-tags">One-Tap Feedback Tags (one per line)</Label>
              <textarea
                id="cfg-tags"
                rows={4}
                value={formState.feedbackTagsText}
                onChange={(e) => setFormState((p) => ({ ...p, feedbackTagsText: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 p-3 text-sm"
              />
            </div>

            <Button type="submit" disabled={savingConfig} className="bg-indigo-600 hover:bg-indigo-700 text-white">
              <Save className="h-4 w-4 mr-2" />
              {savingConfig ? 'Saving Configuration…' : 'Save AI Review Configuration'}
            </Button>
          </form>

          {/* Right Column: Retailer Self-Config Permissions */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 h-fit">
            <div className="flex items-center gap-2 font-display font-semibold text-slate-900">
              <Shield className="h-4 w-4 text-indigo-600" />
              Retailer AI Review Permissions
            </div>
            <p className="text-xs text-slate-600">
              Control whether retailers can customize business name, logo, Google Review URL, tags, and language defaults on their assigned cards. Retailers can never bypass Owner usage limits or access other retailers.
            </p>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex items-center justify-between gap-2">
              <div className="text-xs">
                <div className="font-semibold text-slate-900">Global Retailer Permission</div>
                <div className="text-slate-500">Master switch for all retailers</div>
              </div>
              <Button
                type="button"
                size="sm"
                variant={(overview.settings.allowRetailerAiReviewConfig ?? true) ? 'default' : 'outline'}
                disabled={togglingPermissionId === '__global__'}
                onClick={() =>
                  void handleToggleGlobalRetailerSetting(
                    !(overview.settings.allowRetailerAiReviewConfig ?? true)
                  )
                }
              >
                {(overview.settings.allowRetailerAiReviewConfig ?? true) ? 'Allowed' : 'Locked'}
              </Button>
            </div>

            <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
              {overview.retailers.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-500">No retailers onboarded yet.</div>
              ) : (
                overview.retailers.map((r) => {
                  const allowed = r.allowAiReviewConfig ?? true;
                  return (
                    <div key={r.id} className="py-3 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 truncate">{r.name}</div>
                        <div className="text-[11px] text-slate-500 truncate">{r.email}</div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant={allowed ? 'outline' : 'secondary'}
                        disabled={togglingPermissionId === r.id}
                        onClick={() => void handleToggleRetailerPermission(r.id, !allowed)}
                        className={
                          allowed
                            ? 'text-emerald-700 border-emerald-200 hover:bg-emerald-50'
                            : 'text-slate-600'
                        }
                      >
                        {allowed ? 'Permitted' : 'Restricted'}
                      </Button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
