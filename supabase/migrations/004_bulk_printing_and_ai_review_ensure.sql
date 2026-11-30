-- ============================================================================
-- Migration 004: Bulk Printing System + AI Review Schema Repair (Additive/Idempotent)
-- 1. Ensures all AI Review tables/columns/policies exist cleanly & reloads PostgREST schema cache.
-- 2. Adds printing status/batch tracking columns to public.cards.
-- 3. Creates printing_batches, printing_batch_cards, and printing_batch_history with strict Owner RLS.
-- ============================================================================

-- ============================================================================
-- PART A: ENSURE AI REVIEW TABLES, COLUMNS, INDEXES & POLICIES (FIXES PGRST205)
-- ============================================================================

DO $$
DECLARE
  v_con TEXT;
BEGIN
  FOR v_con IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'cards'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%destination_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.cards DROP CONSTRAINT IF EXISTS %I', v_con);
  END LOOP;

  FOR v_con IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'public_cards'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%destination_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.public_cards DROP CONSTRAINT IF EXISTS %I', v_con);
  END LOOP;

  FOR v_con IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'card_activations'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%destination_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.card_activations DROP CONSTRAINT IF EXISTS %I', v_con);
  END LOOP;

  FOR v_con IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'link_change_requests'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%proposed_destination_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.link_change_requests DROP CONSTRAINT IF EXISTS %I', v_con);
  END LOOP;
END $$;

ALTER TABLE public.cards
  ADD CONSTRAINT cards_destination_type_check
  CHECK (destination_type IN ('none', 'direct_url', 'digital_profile', 'ai_review'));

ALTER TABLE public.public_cards
  ADD CONSTRAINT public_cards_destination_type_check
  CHECK (destination_type IN ('none', 'direct_url', 'digital_profile', 'ai_review'));

ALTER TABLE public.card_activations
  ADD CONSTRAINT card_activations_destination_type_check
  CHECK (destination_type IN ('direct_url', 'digital_profile', 'ai_review'));

ALTER TABLE public.link_change_requests
  ADD CONSTRAINT link_change_requests_proposed_destination_type_check
  CHECK (proposed_destination_type IN ('direct_url', 'digital_profile', 'ai_review'));

ALTER TABLE public.retailers
  ADD COLUMN IF NOT EXISTS allow_ai_review_config BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS allow_retailer_ai_review_config BOOLEAN NOT NULL DEFAULT true;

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
  feedback_tags TEXT[] NOT NULL DEFAULT ARRAY[
    'Good Service',
    'Helpful Staff',
    'Good Quality',
    'Fast Service',
    'Clean Place',
    'Good Value',
    'Friendly Behaviour',
    'Overall Good Experience'
  ]::TEXT[],
  writing_style TEXT NOT NULL DEFAULT 'friendly'
    CHECK (writing_style IN ('friendly', 'professional', 'concise', 'warm')),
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

CREATE INDEX IF NOT EXISTS idx_ai_review_configs_scope ON public.ai_review_configs(scope_type, scope_id);
CREATE INDEX IF NOT EXISTS idx_ai_review_drafts_card_date ON public.ai_review_drafts(card_id, date_key);
CREATE INDEX IF NOT EXISTS idx_ai_review_drafts_date ON public.ai_review_drafts(date_key);
CREATE INDEX IF NOT EXISTS idx_internal_reviews_card_created ON public.internal_reviews(card_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_internal_reviews_retailer ON public.internal_reviews(retailer_id);
CREATE INDEX IF NOT EXISTS idx_review_events_card_date ON public.review_events(card_id, date_key);
CREATE INDEX IF NOT EXISTS idx_review_events_retailer ON public.review_events(retailer_id);

ALTER TABLE public.ai_review_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_review_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.internal_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ai_review_configs_select" ON public.ai_review_configs;
CREATE POLICY "ai_review_configs_select" ON public.ai_review_configs
  FOR SELECT TO authenticated
  USING (
    public.is_owner()
    OR (
      public.is_active_retailer()
      AND (
        (scope_type = 'global' AND scope_id = 'global')
        OR (scope_type = 'retailer' AND retailer_id = public.current_retailer_id())
        OR (
          scope_type = 'card'
          AND EXISTS (
            SELECT 1 FROM public.cards c
            WHERE c.id = ai_review_configs.card_id
              AND c.assigned_retailer_uid = auth.uid()
          )
        )
      )
    )
  );

DROP POLICY IF EXISTS "ai_review_configs_owner_write" ON public.ai_review_configs;
CREATE POLICY "ai_review_configs_owner_write" ON public.ai_review_configs
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

DROP POLICY IF EXISTS "ai_review_configs_retailer_card_write" ON public.ai_review_configs;
CREATE POLICY "ai_review_configs_retailer_card_write" ON public.ai_review_configs
  FOR ALL TO authenticated
  USING (
    public.is_active_retailer()
    AND scope_type = 'card'
    AND retailer_id = public.current_retailer_id()
    AND EXISTS (
      SELECT 1 FROM public.cards c
      WHERE c.id = ai_review_configs.card_id
        AND c.assigned_retailer_uid = auth.uid()
    )
  )
  WITH CHECK (
    public.is_active_retailer()
    AND scope_type = 'card'
    AND retailer_id = public.current_retailer_id()
    AND EXISTS (
      SELECT 1 FROM public.retailers r
      WHERE r.id = public.current_retailer_id()
        AND r.allow_ai_review_config = true
    )
    AND EXISTS (
      SELECT 1 FROM public.cards c
      WHERE c.id = ai_review_configs.card_id
        AND c.assigned_retailer_uid = auth.uid()
        AND 'ai_review' = ANY(c.allowed_modes)
    )
  );

DROP POLICY IF EXISTS "ai_review_drafts_select" ON public.ai_review_drafts;
CREATE POLICY "ai_review_drafts_select" ON public.ai_review_drafts
  FOR SELECT TO authenticated
  USING (
    public.is_owner()
    OR (
      public.is_active_retailer()
      AND EXISTS (
        SELECT 1 FROM public.cards c
        WHERE c.id = ai_review_drafts.card_id
          AND c.assigned_retailer_uid = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "ai_review_drafts_owner_write" ON public.ai_review_drafts;
CREATE POLICY "ai_review_drafts_owner_write" ON public.ai_review_drafts
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

DROP POLICY IF EXISTS "internal_reviews_select" ON public.internal_reviews;
CREATE POLICY "internal_reviews_select" ON public.internal_reviews
  FOR SELECT TO authenticated
  USING (
    public.is_owner()
    OR (
      public.is_active_retailer()
      AND EXISTS (
        SELECT 1 FROM public.cards c
        WHERE c.id = internal_reviews.card_id
          AND c.assigned_retailer_uid = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "internal_reviews_owner_write" ON public.internal_reviews;
CREATE POLICY "internal_reviews_owner_write" ON public.internal_reviews
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

DROP POLICY IF EXISTS "review_events_select" ON public.review_events;
CREATE POLICY "review_events_select" ON public.review_events
  FOR SELECT TO authenticated
  USING (
    public.is_owner()
    OR (
      public.is_active_retailer()
      AND EXISTS (
        SELECT 1 FROM public.cards c
        WHERE c.id = review_events.card_id
          AND c.assigned_retailer_uid = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "review_events_owner_write" ON public.review_events;
CREATE POLICY "review_events_owner_write" ON public.review_events
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

INSERT INTO public.ai_review_configs (
  id, scope_type, scope_id, enabled, business_name, logo_url, google_review_url,
  welcome_message, allow_internal_reviews, allow_voice_input, supported_languages,
  feedback_tags, writing_style, daily_card_limit, daily_global_limit
) VALUES (
  'global',
  'global',
  'global',
  true,
  '',
  '',
  '',
  'Share Your Experience',
  true,
  true,
  ARRAY['en', 'hi', 'mr', 'hinglish']::TEXT[],
  ARRAY[
    'Good Service',
    'Helpful Staff',
    'Good Quality',
    'Fast Service',
    'Clean Place',
    'Good Value',
    'Friendly Behaviour',
    'Overall Good Experience'
  ]::TEXT[],
  'friendly',
  30,
  500
) ON CONFLICT (id) DO NOTHING;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.ai_review_configs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ai_review_drafts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.internal_reviews TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.review_events TO authenticated;

GRANT ALL PRIVILEGES ON public.ai_review_configs TO service_role;
GRANT ALL PRIVILEGES ON public.ai_review_drafts TO service_role;
GRANT ALL PRIVILEGES ON public.internal_reviews TO service_role;
GRANT ALL PRIVILEGES ON public.review_events TO service_role;

-- ============================================================================
-- PART B: BULK CARD PRINTING & PRODUCTION MANAGEMENT TABLES
-- ============================================================================

ALTER TABLE public.cards
  ADD COLUMN IF NOT EXISTS printing_status TEXT NOT NULL DEFAULT 'unbatched'
    CHECK (printing_status IN (
      'unbatched',
      'in_batch',
      'print_files_generated',
      'downloaded',
      'sent_to_printer',
      'printing',
      'printed',
      'qc_passed',
      'ready'
    )),
  ADD COLUMN IF NOT EXISTS printing_batch_id TEXT,
  ADD COLUMN IF NOT EXISTS printing_batch_code TEXT,
  ADD COLUMN IF NOT EXISTS printing_sequence INT;

CREATE INDEX IF NOT EXISTS idx_cards_printing_status ON public.cards(printing_status);
CREATE INDEX IF NOT EXISTS idx_cards_printing_batch ON public.cards(printing_batch_id);

CREATE TABLE IF NOT EXISTS public.printing_batches (
  id TEXT PRIMARY KEY,
  batch_code TEXT NOT NULL UNIQUE,
  batch_name TEXT NOT NULL,
  printing_company_name TEXT DEFAULT '',
  printing_instructions TEXT DEFAULT '',
  card_count INT NOT NULL CHECK (card_count >= 1 AND card_count <= 2000),
  workflow_stage TEXT NOT NULL DEFAULT 'printing_batch_created'
    CHECK (workflow_stage IN (
      'cards_created',
      'cards_selected',
      'printing_batch_created',
      'print_files_generated',
      'files_downloaded',
      'sent_to_printing_company',
      'printing_in_progress',
      'printing_completed',
      'quality_check_completed',
      'cards_ready_for_distribution'
    )),
  layout_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_reprint BOOLEAN NOT NULL DEFAULT false,
  parent_batch_id TEXT,
  parent_batch_code TEXT,
  created_by_uid UUID NOT NULL,
  files_generated_at TIMESTAMPTZ,
  last_downloaded_at TIMESTAMPTZ,
  sent_to_printer_at TIMESTAMPTZ,
  printed_at TIMESTAMPTZ,
  qc_completed_at TIMESTAMPTZ,
  ready_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.printing_batches
  ALTER COLUMN printing_company_name DROP NOT NULL,
  ALTER COLUMN printing_instructions DROP NOT NULL;

CREATE TABLE IF NOT EXISTS public.printing_batch_cards (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES public.printing_batches(id) ON DELETE CASCADE,
  card_id TEXT NOT NULL REFERENCES public.cards(id) ON DELETE CASCADE,
  card_code TEXT NOT NULL,
  slug TEXT NOT NULL,
  card_name TEXT NOT NULL,
  card_type TEXT NOT NULL,
  sequence_number INT NOT NULL CHECK (sequence_number >= 1),
  permanent_url TEXT NOT NULL,
  nfc_url TEXT NOT NULL,
  qr_filename TEXT NOT NULL,
  printing_status TEXT NOT NULL DEFAULT 'in_batch',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (batch_id, card_id),
  UNIQUE (batch_id, sequence_number)
);

CREATE TABLE IF NOT EXISTS public.printing_batch_history (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES public.printing_batches(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'status_change',
    'files_generated',
    'files_downloaded',
    'reprint_created',
    'qc_completed'
  )),
  stage TEXT NOT NULL,
  note TEXT DEFAULT '',
  performed_by_uid UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.printing_batch_history
  ALTER COLUMN note DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_printing_batches_created ON public.printing_batches(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_printing_batch_cards_batch ON public.printing_batch_cards(batch_id, sequence_number);
CREATE INDEX IF NOT EXISTS idx_printing_batch_cards_card ON public.printing_batch_cards(card_id);
CREATE INDEX IF NOT EXISTS idx_printing_batch_history_batch ON public.printing_batch_history(batch_id, created_at DESC);

ALTER TABLE public.printing_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.printing_batch_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.printing_batch_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "printing_batches_owner_only" ON public.printing_batches;
CREATE POLICY "printing_batches_owner_only" ON public.printing_batches
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

DROP POLICY IF EXISTS "printing_batch_cards_owner_only" ON public.printing_batch_cards;
CREATE POLICY "printing_batch_cards_owner_only" ON public.printing_batch_cards
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

DROP POLICY IF EXISTS "printing_batch_history_owner_only" ON public.printing_batch_history;
CREATE POLICY "printing_batch_history_owner_only" ON public.printing_batch_history
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.printing_batches TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.printing_batch_cards TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.printing_batch_history TO authenticated;

GRANT ALL PRIVILEGES ON public.printing_batches TO service_role;
GRANT ALL PRIVILEGES ON public.printing_batch_cards TO service_role;
GRANT ALL PRIVILEGES ON public.printing_batch_history TO service_role;

-- Force PostgREST API schema cache refresh immediately
NOTIFY pgrst, 'reload schema';
