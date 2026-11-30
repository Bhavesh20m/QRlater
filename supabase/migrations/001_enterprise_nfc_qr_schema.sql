-- ============================================================================
-- QRLater Enterprise: NFC + Dynamic QR Card Management Platform
-- Complete Supabase PostgreSQL Schema, Row Level Security (RLS), and Atomic RPCs
-- Compatible with Supabase Free Tier (PostgreSQL + Supabase Auth)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. TABLES
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.admins (
  uid UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  granted_by TEXT NOT NULL DEFAULT 'bootstrap',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.bootstrap_config (
  id TEXT PRIMARY KEY CHECK (id = 'owner'),
  owner_uid UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  owner_email TEXT NOT NULL,
  bootstrapped_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.users (
  uid UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 120),
  role TEXT NOT NULL CHECK (role IN ('owner', 'retailer', 'pending', 'suspended')) DEFAULT 'pending',
  retailer_id TEXT,
  invite_id TEXT,
  invited_by_uid UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.retailers (
  id TEXT PRIMARY KEY,
  uid UUID UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  email TEXT NOT NULL,
  phone TEXT,
  company_name TEXT,
  status TEXT NOT NULL CHECK (status IN ('invited', 'pending', 'active', 'suspended', 'revoked')) DEFAULT 'invited',
  notes TEXT,
  created_by_uid UUID NOT NULL,
  approved_by_uid UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.invitations (
  id TEXT PRIMARY KEY CHECK (char_length(id) >= 12),
  email TEXT NOT NULL,
  retailer_name TEXT NOT NULL CHECK (char_length(retailer_name) BETWEEN 1 AND 120),
  retailer_id TEXT NOT NULL REFERENCES public.retailers(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')) DEFAULT 'pending',
  invited_by_uid UUID NOT NULL,
  accepted_uid UUID,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.cards (
  id TEXT PRIMARY KEY,
  card_code TEXT NOT NULL UNIQUE CHECK (card_code ~ '^[A-Z0-9_-]{3,64}$'),
  slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-zA-Z0-9_-]{8,64}$'),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  card_type TEXT NOT NULL CHECK (card_type IN ('standard_nfc', 'metal_nfc', 'qr_stand', 'sticker_tag')),
  status TEXT NOT NULL CHECK (status IN ('Created', 'Available', 'Assigned', 'Activated', 'Change Requested', 'Suspended', 'Archived')) DEFAULT 'Available',
  assigned_retailer_id TEXT,
  assigned_retailer_uid UUID,
  assigned_retailer_name TEXT,
  customer_id TEXT,
  customer_name TEXT,
  allowed_modes TEXT[] NOT NULL DEFAULT ARRAY['direct_url', 'digital_profile']::TEXT[],
  allowed_profile_fields TEXT[] NOT NULL DEFAULT ARRAY[
    'displayName', 'businessName', 'bio', 'avatarUrl', 'website',
    'instagram', 'linkedin', 'whatsapp', 'googleReview', 'emailPublic', 'phonePublic'
  ]::TEXT[],
  destination_type TEXT NOT NULL CHECK (destination_type IN ('none', 'direct_url', 'digital_profile')) DEFAULT 'none',
  direct_url TEXT NOT NULL DEFAULT '',
  profile_data JSONB NOT NULL DEFAULT '{}'::JSONB,
  activated_by_uid UUID,
  activated_by_retailer_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  assigned_at TIMESTAMPTZ,
  activated_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Non-PII public routing mirror (enumeration locked via RLS + single-slug RPC)
CREATE TABLE IF NOT EXISTS public.public_cards (
  slug TEXT PRIMARY KEY REFERENCES public.cards(slug) ON DELETE CASCADE,
  card_code TEXT NOT NULL,
  card_name TEXT NOT NULL,
  status TEXT NOT NULL,
  destination_type TEXT NOT NULL CHECK (destination_type IN ('none', 'direct_url', 'digital_profile')) DEFAULT 'none',
  direct_url TEXT NOT NULL DEFAULT '',
  profile_data JSONB NOT NULL DEFAULT '{}'::JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.customers (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES public.cards(id) ON DELETE CASCADE,
  card_code TEXT NOT NULL,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  email TEXT,
  business_name TEXT,
  retailer_id TEXT NOT NULL,
  retailer_uid UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.card_assignments (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES public.cards(id) ON DELETE CASCADE,
  card_code TEXT NOT NULL,
  from_retailer_id TEXT,
  to_retailer_id TEXT,
  to_retailer_uid UUID,
  to_retailer_name TEXT,
  action_type TEXT NOT NULL CHECK (action_type IN ('assigned', 'revoked', 'transferred')),
  was_activated BOOLEAN NOT NULL DEFAULT false,
  destination_preserved BOOLEAN NOT NULL DEFAULT true,
  note TEXT,
  performed_by_uid UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.card_activations (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES public.cards(id) ON DELETE CASCADE,
  card_code TEXT NOT NULL,
  slug TEXT NOT NULL,
  retailer_id TEXT NOT NULL,
  retailer_uid UUID NOT NULL,
  retailer_name TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  destination_type TEXT NOT NULL CHECK (destination_type IN ('direct_url', 'digital_profile')),
  initial_destination_summary TEXT,
  activated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.link_change_requests (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES public.cards(id) ON DELETE CASCADE,
  card_code TEXT NOT NULL,
  slug TEXT NOT NULL,
  card_name TEXT NOT NULL,
  retailer_id TEXT NOT NULL,
  retailer_uid UUID NOT NULL,
  retailer_name TEXT NOT NULL,
  current_destination_type TEXT,
  current_summary TEXT,
  proposed_destination_type TEXT NOT NULL CHECK (proposed_destination_type IN ('direct_url', 'digital_profile')),
  proposed_direct_url TEXT NOT NULL DEFAULT '',
  proposed_profile_data JSONB NOT NULL DEFAULT '{}'::JSONB,
  reason TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')) DEFAULT 'pending',
  admin_note TEXT,
  reviewed_by_uid UUID,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.card_transfer_requests (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES public.cards(id) ON DELETE CASCADE,
  card_code TEXT NOT NULL,
  from_retailer_id TEXT NOT NULL,
  from_retailer_uid UUID NOT NULL,
  to_retailer_id TEXT,
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')) DEFAULT 'pending',
  admin_note TEXT,
  reviewed_by_uid UUID,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.commission_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  card_type TEXT NOT NULL CHECK (card_type IN ('all', 'standard_nfc', 'metal_nfc', 'qr_stand', 'sticker_tag')),
  selling_price NUMERIC(12, 2) NOT NULL CHECK (selling_price >= 0 AND selling_price <= 100000),
  commission_type TEXT NOT NULL CHECK (commission_type IN ('flat', 'percentage')),
  commission_value NUMERIC(12, 2) NOT NULL CHECK (commission_value >= 0 AND commission_value <= 100000),
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by_uid UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.sales (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES public.cards(id) ON DELETE CASCADE,
  card_code TEXT NOT NULL,
  card_type TEXT NOT NULL,
  retailer_id TEXT NOT NULL,
  retailer_uid UUID NOT NULL,
  retailer_name TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  selling_price NUMERIC(12, 2) NOT NULL DEFAULT 0,
  commission_rule_id TEXT,
  commission_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  payment_status TEXT NOT NULL CHECK (payment_status IN ('recorded', 'voided')) DEFAULT 'recorded',
  recorded_by_uid UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.commission_records (
  id TEXT PRIMARY KEY,
  sale_id TEXT NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  card_id TEXT NOT NULL,
  card_code TEXT NOT NULL,
  retailer_id TEXT NOT NULL,
  retailer_uid UUID NOT NULL,
  retailer_name TEXT NOT NULL,
  amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('unpaid', 'paid')) DEFAULT 'unpaid',
  payment_reference TEXT,
  payment_note TEXT,
  paid_at TIMESTAMPTZ,
  paid_by_uid UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.scan_events (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  card_code TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('qr', 'nfc', 'direct_web', 'unknown')) DEFAULT 'unknown',
  date_key TEXT NOT NULL,
  month_key TEXT NOT NULL,
  user_agent_type TEXT NOT NULL CHECK (user_agent_type IN ('mobile', 'desktop', 'tablet', 'unknown')) DEFAULT 'unknown',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id TEXT PRIMARY KEY,
  actor_uid UUID NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('owner', 'retailer')),
  action_type TEXT NOT NULL,
  target_entity_type TEXT NOT NULL,
  target_entity_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  before_summary TEXT,
  after_summary TEXT,
  reference_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.platform_settings (
  id TEXT PRIMARY KEY CHECK (id = 'global'),
  brand_name TEXT NOT NULL DEFAULT 'QRLater Enterprise',
  canonical_domain TEXT NOT NULL DEFAULT '',
  nfc_instructions TEXT NOT NULL DEFAULT '',
  require_customer_email BOOLEAN NOT NULL DEFAULT false,
  allow_retailer_transfer_requests BOOLEAN NOT NULL DEFAULT true,
  default_allowed_modes TEXT[] NOT NULL DEFAULT ARRAY['direct_url', 'digital_profile']::TEXT[],
  updated_by_uid UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Indexes for common queries
CREATE INDEX IF NOT EXISTS idx_cards_retailer_uid ON public.cards(assigned_retailer_uid);
CREATE INDEX IF NOT EXISTS idx_cards_status ON public.cards(status);
CREATE INDEX IF NOT EXISTS idx_sales_retailer_uid ON public.sales(retailer_uid);
CREATE INDEX IF NOT EXISTS idx_commission_records_retailer_uid ON public.commission_records(retailer_uid);
CREATE INDEX IF NOT EXISTS idx_scan_events_slug_date ON public.scan_events(slug, date_key);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON public.audit_logs(created_at DESC);

-- ----------------------------------------------------------------------------
-- 2. SECURITY HELPER FUNCTIONS
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.is_owner()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admins WHERE uid = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.is_active_retailer()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users u
    JOIN public.retailers r ON r.id = u.retailer_id
    WHERE u.uid = auth.uid()
      AND u.role = 'retailer'
      AND r.uid = auth.uid()
      AND r.status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.current_retailer_id()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT retailer_id FROM public.users WHERE uid = auth.uid() AND role = 'retailer' LIMIT 1;
$$;

-- ----------------------------------------------------------------------------
-- 3. ENABLE ROW LEVEL SECURITY ON EVERY TABLE
-- ----------------------------------------------------------------------------

ALTER TABLE public.admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bootstrap_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.retailers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.public_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.card_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.card_activations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.link_change_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.card_transfer_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commission_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commission_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scan_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 4. STRICT RLS POLICIES
-- ----------------------------------------------------------------------------

-- admins
DROP POLICY IF EXISTS "admins_select" ON public.admins;
CREATE POLICY "admins_select" ON public.admins
  FOR SELECT TO authenticated
  USING (uid = auth.uid() OR public.is_owner());

DROP POLICY IF EXISTS "admins_owner_manage" ON public.admins;
CREATE POLICY "admins_owner_manage" ON public.admins
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

-- bootstrap_config (locked read for signed-in bootstrap check, writes only via atomic RPC)
DROP POLICY IF EXISTS "bootstrap_select" ON public.bootstrap_config;
CREATE POLICY "bootstrap_select" ON public.bootstrap_config
  FOR SELECT TO authenticated
  USING (id = 'owner');

-- users (public registration strictly 'pending' — zero self-elevation!)
DROP POLICY IF EXISTS "users_select" ON public.users;
CREATE POLICY "users_select" ON public.users
  FOR SELECT TO authenticated
  USING (uid = auth.uid() OR public.is_owner());

DROP POLICY IF EXISTS "users_insert_pending" ON public.users;
CREATE POLICY "users_insert_pending" ON public.users
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_owner()
    OR (
      uid = auth.uid()
      AND lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
      AND role = 'pending'
      AND retailer_id IS NULL
      AND invite_id IS NULL
    )
  );

DROP POLICY IF EXISTS "users_update" ON public.users;
CREATE POLICY "users_update" ON public.users
  FOR UPDATE TO authenticated
  USING (uid = auth.uid() OR public.is_owner())
  WITH CHECK (
    public.is_owner()
    OR (
      uid = auth.uid()
      AND role = (SELECT u.role FROM public.users u WHERE u.uid = auth.uid())
      AND coalesce(retailer_id, '') = coalesce((SELECT u.retailer_id FROM public.users u WHERE u.uid = auth.uid()), '')
    )
  );

-- retailers
DROP POLICY IF EXISTS "retailers_select" ON public.retailers;
CREATE POLICY "retailers_select" ON public.retailers
  FOR SELECT TO authenticated
  USING (public.is_owner() OR uid = auth.uid());

DROP POLICY IF EXISTS "retailers_owner_write" ON public.retailers;
CREATE POLICY "retailers_owner_write" ON public.retailers
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

-- invitations
DROP POLICY IF EXISTS "invitations_owner_all" ON public.invitations;
CREATE POLICY "invitations_owner_all" ON public.invitations
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

-- cards (Retailers see ONLY assigned cards; Owner has full access; activation uses RPC)
DROP POLICY IF EXISTS "cards_select" ON public.cards;
CREATE POLICY "cards_select" ON public.cards
  FOR SELECT TO authenticated
  USING (
    public.is_owner()
    OR (public.is_active_retailer() AND assigned_retailer_uid = auth.uid())
  );

DROP POLICY IF EXISTS "cards_owner_write" ON public.cards;
CREATE POLICY "cards_owner_write" ON public.cards
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

-- public_cards (ZERO public list policy — anti-enumeration! Lookups go via get_public_card_by_slug RPC)
DROP POLICY IF EXISTS "public_cards_owner_all" ON public.public_cards;
CREATE POLICY "public_cards_owner_all" ON public.public_cards
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

-- customers
DROP POLICY IF EXISTS "customers_select" ON public.customers;
CREATE POLICY "customers_select" ON public.customers
  FOR SELECT TO authenticated
  USING (public.is_owner() OR (public.is_active_retailer() AND retailer_uid = auth.uid()));

DROP POLICY IF EXISTS "customers_owner_write" ON public.customers;
CREATE POLICY "customers_owner_write" ON public.customers
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

-- card_assignments
DROP POLICY IF EXISTS "assignments_select" ON public.card_assignments;
CREATE POLICY "assignments_select" ON public.card_assignments
  FOR SELECT TO authenticated
  USING (public.is_owner() OR (public.is_active_retailer() AND to_retailer_uid = auth.uid()));

DROP POLICY IF EXISTS "assignments_owner_insert" ON public.card_assignments;
CREATE POLICY "assignments_owner_insert" ON public.card_assignments
  FOR INSERT TO authenticated
  WITH CHECK (public.is_owner());

-- card_activations
DROP POLICY IF EXISTS "activations_select" ON public.card_activations;
CREATE POLICY "activations_select" ON public.card_activations
  FOR SELECT TO authenticated
  USING (public.is_owner() OR (public.is_active_retailer() AND retailer_uid = auth.uid()));

DROP POLICY IF EXISTS "activations_owner_insert" ON public.card_activations;
CREATE POLICY "activations_owner_insert" ON public.card_activations
  FOR INSERT TO authenticated
  WITH CHECK (public.is_owner());

-- link_change_requests
DROP POLICY IF EXISTS "link_requests_select" ON public.link_change_requests;
CREATE POLICY "link_requests_select" ON public.link_change_requests
  FOR SELECT TO authenticated
  USING (public.is_owner() OR (public.is_active_retailer() AND retailer_uid = auth.uid()));

DROP POLICY IF EXISTS "link_requests_owner_all" ON public.link_change_requests;
CREATE POLICY "link_requests_owner_all" ON public.link_change_requests
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

-- card_transfer_requests
DROP POLICY IF EXISTS "transfer_requests_select" ON public.card_transfer_requests;
CREATE POLICY "transfer_requests_select" ON public.card_transfer_requests
  FOR SELECT TO authenticated
  USING (public.is_owner() OR (public.is_active_retailer() AND from_retailer_uid = auth.uid()));

DROP POLICY IF EXISTS "transfer_requests_retailer_insert" ON public.card_transfer_requests;
CREATE POLICY "transfer_requests_retailer_insert" ON public.card_transfer_requests
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_owner()
    OR (
      public.is_active_retailer()
      AND from_retailer_uid = auth.uid()
      AND from_retailer_id = public.current_retailer_id()
      AND status = 'pending'
    )
  );

DROP POLICY IF EXISTS "transfer_requests_owner_update" ON public.card_transfer_requests;
CREATE POLICY "transfer_requests_owner_update" ON public.card_transfer_requests
  FOR UPDATE TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

-- commission_rules
DROP POLICY IF EXISTS "commission_rules_select" ON public.commission_rules;
CREATE POLICY "commission_rules_select" ON public.commission_rules
  FOR SELECT TO authenticated
  USING (public.is_owner() OR public.is_active_retailer());

DROP POLICY IF EXISTS "commission_rules_owner_write" ON public.commission_rules;
CREATE POLICY "commission_rules_owner_write" ON public.commission_rules
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

-- sales
DROP POLICY IF EXISTS "sales_select" ON public.sales;
CREATE POLICY "sales_select" ON public.sales
  FOR SELECT TO authenticated
  USING (public.is_owner() OR (public.is_active_retailer() AND retailer_uid = auth.uid()));

DROP POLICY IF EXISTS "sales_owner_write" ON public.sales;
CREATE POLICY "sales_owner_write" ON public.sales
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

-- commission_records
DROP POLICY IF EXISTS "comm_records_select" ON public.commission_records;
CREATE POLICY "comm_records_select" ON public.commission_records
  FOR SELECT TO authenticated
  USING (public.is_owner() OR (public.is_active_retailer() AND retailer_uid = auth.uid()));

DROP POLICY IF EXISTS "comm_records_owner_write" ON public.commission_records;
CREATE POLICY "comm_records_owner_write" ON public.commission_records
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

-- scan_events (Owner read; public creation via record_public_scan RPC)
DROP POLICY IF EXISTS "scan_events_owner_select" ON public.scan_events;
CREATE POLICY "scan_events_owner_select" ON public.scan_events
  FOR SELECT TO authenticated
  USING (public.is_owner());

-- audit_logs
DROP POLICY IF EXISTS "audit_logs_owner_select" ON public.audit_logs;
CREATE POLICY "audit_logs_owner_select" ON public.audit_logs
  FOR SELECT TO authenticated
  USING (public.is_owner());

DROP POLICY IF EXISTS "audit_logs_insert" ON public.audit_logs;
CREATE POLICY "audit_logs_insert" ON public.audit_logs
  FOR INSERT TO authenticated
  WITH CHECK (
    (public.is_owner() AND actor_role = 'owner' AND actor_uid = auth.uid())
    OR (
      public.is_active_retailer()
      AND actor_role = 'retailer'
      AND actor_uid = auth.uid()
      AND action_type IN ('card_activated', 'link_change_requested', 'transfer_requested')
    )
  );

-- platform_settings
DROP POLICY IF EXISTS "platform_settings_select" ON public.platform_settings;
CREATE POLICY "platform_settings_select" ON public.platform_settings
  FOR SELECT TO authenticated
  USING (id = 'global' AND (public.is_owner() OR public.is_active_retailer()));

DROP POLICY IF EXISTS "platform_settings_owner_write" ON public.platform_settings;
CREATE POLICY "platform_settings_owner_write" ON public.platform_settings
  FOR ALL TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

-- ----------------------------------------------------------------------------
-- 5. ATOMIC SECURITY DEFINER RPCs
-- ----------------------------------------------------------------------------

-- A. Non-enumerable single public card lookup (/c/:slug)
CREATE OR REPLACE FUNCTION public.get_public_card_by_slug(p_slug TEXT)
RETURNS TABLE (
  slug TEXT,
  card_code TEXT,
  card_name TEXT,
  status TEXT,
  destination_type TEXT,
  direct_url TEXT,
  profile_data JSONB
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT pc.slug, pc.card_code, pc.card_name, pc.status, pc.destination_type, pc.direct_url, pc.profile_data
  FROM public.public_cards pc
  WHERE pc.slug = p_slug
  LIMIT 1;
$$;

-- B. Privacy-safe public scan logger
CREATE OR REPLACE FUNCTION public.record_public_scan(
  p_id TEXT,
  p_slug TEXT,
  p_card_code TEXT,
  p_source TEXT,
  p_date_key TEXT,
  p_month_key TEXT,
  p_ua_type TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.public_cards WHERE slug = p_slug) THEN
    RETURN;
  END IF;
  INSERT INTO public.scan_events (id, slug, card_code, source, date_key, month_key, user_agent_type)
  VALUES (
    p_id,
    p_slug,
    p_card_code,
    CASE WHEN p_source IN ('qr', 'nfc', 'direct_web', 'unknown') THEN p_source ELSE 'unknown' END,
    p_date_key,
    p_month_key,
    CASE WHEN p_ua_type IN ('mobile', 'desktop', 'tablet', 'unknown') THEN p_ua_type ELSE 'unknown' END
  );
END;
$$;

-- C. One-time Owner Bootstrap (atomic lock)
CREATE OR REPLACE FUNCTION public.bootstrap_first_owner(p_canonical_domain TEXT DEFAULT '')
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_email TEXT := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_name TEXT;
BEGIN
  IF v_uid IS NULL OR v_email = '' THEN
    RAISE EXCEPTION 'Verified authentication session is required.';
  END IF;

  -- Lock table row check so only ONE owner can ever bootstrap
  IF EXISTS (SELECT 1 FROM public.bootstrap_config WHERE id = 'owner') THEN
    RAISE EXCEPTION 'Owner bootstrap is already completed and locked.';
  END IF;

  v_name := coalesce(nullif(auth.jwt() -> 'user_metadata' ->> 'full_name', ''), split_part(v_email, '@', 1), 'Platform Owner');

  INSERT INTO public.bootstrap_config (id, owner_uid, owner_email)
  VALUES ('owner', v_uid, v_email);

  INSERT INTO public.admins (uid, email, granted_by)
  VALUES (v_uid, v_email, 'bootstrap');

  INSERT INTO public.users (uid, email, display_name, role)
  VALUES (v_uid, v_email, left(v_name, 120), 'owner')
  ON CONFLICT (uid) DO UPDATE
    SET role = 'owner', updated_at = now();

  INSERT INTO public.platform_settings (id, brand_name, canonical_domain, nfc_instructions, updated_by_uid)
  VALUES (
    'global',
    'QRLater Enterprise',
    coalesce(p_canonical_domain, ''),
    '1. Install a standard NDEF NFC writer app (e.g., NFC Tools on iOS or Android).\n2. Select Write -> Add a Record -> URL / URI.\n3. Paste the exact Permanent Card URL (/c/<slug>) copied from this console.\n4. Hold the physical NFC business card flat against your phone NFC antenna until write confirmation completes.\n5. Test with a phone tap and QR scan; future destination updates automatically sync without reprogramming.',
    v_uid
  )
  ON CONFLICT (id) DO NOTHING;
END;
$$;

-- D. Gmail Invitation Claim (atomic)
CREATE OR REPLACE FUNCTION public.accept_retailer_invitation(p_invite_id TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_email TEXT := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_inv RECORD;
  v_name TEXT;
BEGIN
  IF v_uid IS NULL OR v_email = '' THEN
    RAISE EXCEPTION 'Authenticated verified email session required.';
  END IF;

  SELECT * INTO v_inv
  FROM public.invitations
  WHERE id = p_invite_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found.';
  END IF;

  IF v_inv.status <> 'pending' THEN
    RAISE EXCEPTION 'Invitation is already %.', v_inv.status;
  END IF;

  IF v_inv.expires_at <= now() THEN
    RAISE EXCEPTION 'This invitation has expired.';
  END IF;

  IF lower(v_inv.email) <> v_email THEN
    RAISE EXCEPTION 'Invitation email (%) does not match signed-in account (%).', v_inv.email, v_email;
  END IF;

  UPDATE public.invitations
  SET status = 'accepted', accepted_uid = v_uid, updated_at = now()
  WHERE id = v_inv.id;

  UPDATE public.retailers
  SET uid = v_uid, status = 'active', updated_at = now()
  WHERE id = v_inv.retailer_id;

  v_name := coalesce(nullif(auth.jwt() -> 'user_metadata' ->> 'full_name', ''), v_inv.retailer_name, 'Retailer');

  INSERT INTO public.users (uid, email, display_name, role, retailer_id, invite_id, invited_by_uid)
  VALUES (v_uid, v_email, left(v_name, 120), 'retailer', v_inv.retailer_id, v_inv.id, v_inv.invited_by_uid)
  ON CONFLICT (uid) DO UPDATE
    SET role = 'retailer',
        retailer_id = v_inv.retailer_id,
        invite_id = v_inv.id,
        invited_by_uid = v_inv.invited_by_uid,
        updated_at = now();
END;
$$;

-- E. Atomic Single-Use Retailer Card Activation
CREATE OR REPLACE FUNCTION public.activate_card_atomically(
  p_card_id TEXT,
  p_customer_id TEXT,
  p_customer_name TEXT,
  p_customer_email TEXT,
  p_destination_type TEXT,
  p_direct_url TEXT,
  p_profile_data JSONB,
  p_activation_id TEXT,
  p_sale_id TEXT,
  p_commission_id TEXT,
  p_audit_id TEXT,
  p_destination_summary TEXT
)
RETURNS TABLE (sale_id TEXT, activation_id TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_card RECORD;
  v_retailer RECORD;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_retailer() THEN
    RAISE EXCEPTION 'Active authorized retailer session required.';
  END IF;

  SELECT * INTO v_retailer
  FROM public.retailers
  WHERE uid = v_uid AND status = 'active'
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Retailer profile is not active.';
  END IF;

  SELECT * INTO v_card
  FROM public.cards
  WHERE id = p_card_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Card record no longer exists.';
  END IF;

  IF v_card.assigned_retailer_uid IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'This card is not assigned to your retailer account.';
  END IF;

  IF v_card.status <> 'Assigned' THEN
    RAISE EXCEPTION 'Card cannot be activated because its status is "%".', v_card.status;
  END IF;

  IF NOT (p_destination_type = ANY(v_card.allowed_modes)) THEN
    RAISE EXCEPTION 'Destination mode "%" is not enabled for this card.', p_destination_type;
  END IF;

  UPDATE public.cards
  SET status = 'Activated',
      customer_id = p_customer_id,
      customer_name = left(p_customer_name, 120),
      destination_type = p_destination_type,
      direct_url = coalesce(p_direct_url, ''),
      profile_data = coalesce(p_profile_data, '{}'::JSONB),
      activated_by_uid = v_uid,
      activated_by_retailer_id = v_retailer.id,
      activated_at = now(),
      updated_at = now()
  WHERE id = v_card.id;

  UPDATE public.public_cards
  SET status = 'Activated',
      destination_type = p_destination_type,
      direct_url = coalesce(p_direct_url, ''),
      profile_data = coalesce(p_profile_data, '{}'::JSONB),
      updated_at = now()
  WHERE slug = v_card.slug;

  INSERT INTO public.customers (id, card_id, card_code, name, email, business_name, retailer_id, retailer_uid)
  VALUES (
    p_customer_id,
    v_card.id,
    v_card.card_code,
    left(p_customer_name, 120),
    nullif(trim(coalesce(p_customer_email, '')), ''),
    nullif(trim(coalesce(p_profile_data ->> 'businessName', '')), ''),
    v_retailer.id,
    v_uid
  );

  INSERT INTO public.card_activations (
    id, card_id, card_code, slug, retailer_id, retailer_uid, retailer_name,
    customer_id, customer_name, destination_type, initial_destination_summary
  ) VALUES (
    p_activation_id, v_card.id, v_card.card_code, v_card.slug, v_retailer.id, v_uid, v_retailer.name,
    p_customer_id, left(p_customer_name, 120), p_destination_type, left(coalesce(p_destination_summary, ''), 300)
  );

  INSERT INTO public.audit_logs (
    id, actor_uid, actor_role, action_type, target_entity_type, target_entity_id,
    summary, after_summary, reference_id
  ) VALUES (
    p_audit_id, v_uid, 'retailer', 'card_activated', 'card', v_card.id,
    'Retailer ' || v_retailer.name || ' activated ' || v_card.card_code || ' for ' || left(p_customer_name, 120),
    left(coalesce(p_destination_summary, ''), 400),
    p_activation_id
  );

  RETURN QUERY SELECT ''::TEXT, p_activation_id;
END;
$$;

-- F. Retailer Link-Change Request (keeps existing live destination active!)
CREATE OR REPLACE FUNCTION public.submit_link_change_request(
  p_req_id TEXT,
  p_card_id TEXT,
  p_proposed_type TEXT,
  p_proposed_url TEXT,
  p_proposed_profile JSONB,
  p_reason TEXT,
  p_current_summary TEXT,
  p_after_summary TEXT,
  p_audit_id TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_card RECORD;
  v_retailer RECORD;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_retailer() THEN
    RAISE EXCEPTION 'Active retailer authorization required.';
  END IF;

  SELECT * INTO v_retailer FROM public.retailers WHERE uid = v_uid AND status = 'active' LIMIT 1;
  SELECT * INTO v_card FROM public.cards WHERE id = p_card_id FOR UPDATE;

  IF NOT FOUND OR v_card.assigned_retailer_uid IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Card not assigned to your retailer account.';
  END IF;

  IF v_card.status NOT IN ('Activated', 'Change Requested') THEN
    RAISE EXCEPTION 'Link change requests are only supported on Activated cards.';
  END IF;

  IF NOT (p_proposed_type = ANY(v_card.allowed_modes)) THEN
    RAISE EXCEPTION 'Destination mode "%" is not allowed on this card.', p_proposed_type;
  END IF;

  INSERT INTO public.link_change_requests (
    id, card_id, card_code, slug, card_name, retailer_id, retailer_uid, retailer_name,
    current_destination_type, current_summary, proposed_destination_type, proposed_direct_url,
    proposed_profile_data, reason, status
  ) VALUES (
    p_req_id, v_card.id, v_card.card_code, v_card.slug, v_card.name, v_retailer.id, v_uid, v_retailer.name,
    CASE WHEN v_card.destination_type = 'none' THEN NULL ELSE v_card.destination_type END,
    p_current_summary, p_proposed_type, coalesce(p_proposed_url, ''), coalesce(p_proposed_profile, '{}'::JSONB),
    nullif(trim(coalesce(p_reason, '')), ''), 'pending'
  );

  -- public_cards stays untouched so customer destination stays live while pending!
  IF v_card.status = 'Activated' THEN
    UPDATE public.cards SET status = 'Change Requested', updated_at = now() WHERE id = v_card.id;
  END IF;

  INSERT INTO public.audit_logs (
    id, actor_uid, actor_role, action_type, target_entity_type, target_entity_id,
    summary, after_summary, reference_id
  ) VALUES (
    p_audit_id, v_uid, 'retailer', 'link_change_requested', 'card', v_card.id,
    v_retailer.name || ' requested link change for ' || v_card.card_code,
    left(coalesce(p_after_summary, ''), 400), p_req_id
  );

  RETURN p_req_id;
END;
$$;

-- Grants for schema, tables (enforced by RLS), and RPC executions
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

GRANT SELECT ON public.bootstrap_config TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.admins TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.users TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.retailers TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.invitations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cards TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.public_cards TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.customers TO authenticated;
GRANT SELECT, INSERT ON public.card_assignments TO authenticated;
GRANT SELECT, INSERT ON public.card_activations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.link_change_requests TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.card_transfer_requests TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.commission_rules TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sales TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.commission_records TO authenticated;
GRANT SELECT ON public.scan_events TO authenticated;
GRANT SELECT, INSERT ON public.audit_logs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.platform_settings TO authenticated;

GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO service_role;

GRANT EXECUTE ON FUNCTION public.get_public_card_by_slug(TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_public_scan(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.bootstrap_first_owner(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accept_retailer_invitation(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.activate_card_atomically(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_link_change_request(TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT, TEXT, TEXT) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
