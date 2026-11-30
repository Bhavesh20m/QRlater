-- ============================================================================
-- 005: Common QR Sequential Retailer Card Setup
-- One Common QR per owner-assigned retailer batch. The retailer scans the same
-- QR repeatedly and the backend hands out the next pending card in sequence.
-- All queue mutations happen inside SECURITY DEFINER RPCs so they are atomic;
-- the client has read-only RLS access to its own rows.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. TABLES
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.common_qr_batches (
  id TEXT PRIMARY KEY,
  batch_code TEXT NOT NULL UNIQUE,
  retailer_id TEXT NOT NULL REFERENCES public.retailers(id) ON DELETE CASCADE,
  retailer_uid UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  retailer_name TEXT NOT NULL,
  card_ids TEXT[] NOT NULL,
  card_codes TEXT[] NOT NULL,
  total_cards INT NOT NULL CHECK (total_cards >= 1 AND total_cards <= 500),
  configured_count INT NOT NULL DEFAULT 0 CHECK (configured_count >= 0),
  pending_count INT NOT NULL DEFAULT 0 CHECK (pending_count >= 0),
  failed_count INT NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'completed', 'suspended', 'revoked')),
  common_qr_token_hash TEXT NOT NULL CHECK (char_length(common_qr_token_hash) = 64),
  common_qr_token TEXT,
  common_qr_url TEXT,
  created_by_uid UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS common_qr_batches_token_hash_idx
  ON public.common_qr_batches (common_qr_token_hash);
CREATE INDEX IF NOT EXISTS common_qr_batches_retailer_uid_idx
  ON public.common_qr_batches (retailer_uid, created_at DESC);

CREATE TABLE IF NOT EXISTS public.batch_card_setups (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES public.common_qr_batches(id) ON DELETE CASCADE,
  retailer_uid UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  card_id TEXT NOT NULL REFERENCES public.cards(id) ON DELETE CASCADE,
  card_code TEXT NOT NULL,
  sequence_number INT NOT NULL CHECK (sequence_number >= 1),
  setup_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (setup_status IN ('pending', 'in_progress', 'configured', 'failed')),
  reserved_by_uid UUID,
  reserved_at TIMESTAMPTZ,
  reservation_id TEXT,
  reservation_expires_at TIMESTAMPTZ,
  configured_at TIMESTAMPTZ,
  configured_by_uid UUID,
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (batch_id, card_id),
  UNIQUE (batch_id, sequence_number)
);

CREATE INDEX IF NOT EXISTS batch_card_setups_batch_status_idx
  ON public.batch_card_setups (batch_id, setup_status, sequence_number);

-- ----------------------------------------------------------------------------
-- 2. ROW LEVEL SECURITY (read-only for clients; writes go through RPCs)
-- ----------------------------------------------------------------------------

ALTER TABLE public.common_qr_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.batch_card_setups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "common_qr_batches_select" ON public.common_qr_batches;
CREATE POLICY "common_qr_batches_select" ON public.common_qr_batches
  FOR SELECT TO authenticated
  USING (public.is_owner() OR retailer_uid = auth.uid());

DROP POLICY IF EXISTS "batch_card_setups_select" ON public.batch_card_setups;
CREATE POLICY "batch_card_setups_select" ON public.batch_card_setups
  FOR SELECT TO authenticated
  USING (public.is_owner() OR retailer_uid = auth.uid());

REVOKE INSERT, UPDATE, DELETE ON public.common_qr_batches FROM authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.batch_card_setups FROM authenticated;
GRANT SELECT ON public.common_qr_batches TO authenticated;
GRANT SELECT ON public.batch_card_setups TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. OWNER: CREATE BATCH + SEQUENCED PENDING SETUPS
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_common_qr_batch(
  p_batch_id TEXT,
  p_batch_code TEXT,
  p_retailer_id TEXT,
  p_card_ids TEXT[],
  p_token_hash TEXT,
  p_token TEXT,
  p_qr_url TEXT,
  p_audit_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_ret RECORD;
  v_batch public.common_qr_batches;
  v_count INT;
BEGIN
  IF NOT public.is_owner() THEN
    RAISE EXCEPTION 'Only the owner can create Common QR batches.';
  END IF;

  IF p_card_ids IS NULL OR array_length(p_card_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'No cards selected for this batch.';
  END IF;
  IF array_length(p_card_ids, 1) > 500 THEN
    RAISE EXCEPTION 'A batch cannot exceed 500 cards.';
  END IF;
  IF (SELECT count(DISTINCT card_id) FROM unnest(p_card_ids) AS u(card_id)) <> array_length(p_card_ids, 1) THEN
    RAISE EXCEPTION 'Duplicate cards are not allowed in a batch.';
  END IF;

  SELECT * INTO v_ret FROM public.retailers WHERE id = p_retailer_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Retailer not found.';
  END IF;
  IF v_ret.status <> 'active' OR v_ret.uid IS NULL THEN
    RAISE EXCEPTION 'Retailer must be active with a linked account.';
  END IF;

  SELECT count(*) INTO v_count
  FROM public.cards
  WHERE id = ANY (p_card_ids)
    AND assigned_retailer_id = v_ret.id
    AND assigned_retailer_uid = v_ret.uid
    AND status = 'Assigned';

  IF v_count <> array_length(p_card_ids, 1) THEN
    RAISE EXCEPTION 'Every card must be assigned to this retailer and not yet activated.';
  END IF;

  INSERT INTO public.common_qr_batches (
    id, batch_code, retailer_id, retailer_uid, retailer_name,
    card_ids, card_codes, total_cards, configured_count, pending_count,
    failed_count, status, common_qr_token_hash, common_qr_token,
    common_qr_url, created_by_uid
  )
  SELECT
    p_batch_id, p_batch_code, v_ret.id, v_ret.uid, v_ret.name,
    array_agg(c.id ORDER BY u.ord), array_agg(c.card_code ORDER BY u.ord),
    count(*), 0, count(*), 0, 'active', p_token_hash, p_token,
    p_qr_url, v_uid
  FROM unnest(p_card_ids) WITH ORDINALITY AS u(card_id, ord)
  JOIN public.cards c ON c.id = u.card_id
  RETURNING * INTO v_batch;

  INSERT INTO public.batch_card_setups (
    id, batch_id, retailer_uid, card_id, card_code, sequence_number
  )
  SELECT
    p_batch_id || '-s' || lpad(u.ord::text, 3, '0'),
    p_batch_id, v_ret.uid, c.id, c.card_code, u.ord
  FROM unnest(p_card_ids) WITH ORDINALITY AS u(card_id, ord)
  JOIN public.cards c ON c.id = u.card_id;

  INSERT INTO public.audit_logs (
    id, actor_uid, actor_role, action_type, target_entity_type,
    target_entity_id, summary
  ) VALUES (
    p_audit_id, v_uid, 'owner', 'common_qr_batch_created',
    'common_qr_batch', p_batch_id,
    left(format('Created Common QR batch %s for %s with %s cards', p_batch_code, v_ret.name, v_count), 400)
  );

  RETURN to_jsonb(v_batch)
    || jsonb_build_object('common_qr_token', p_token, 'common_qr_url', p_qr_url);
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. RETAILER: RESERVE THE NEXT CARD (ATOMIC, SEQUENTIAL)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.reserve_next_batch_card(p_token_hash TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_batch public.common_qr_batches;
  v_setup public.batch_card_setups;
  v_card public.cards;
  v_reservation TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  -- Serialize reservations per batch: only one tab can be inside this block.
  SELECT * INTO v_batch
  FROM public.common_qr_batches
  WHERE common_qr_token_hash = p_token_hash AND retailer_uid = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'denied', 'reason', 'Invalid or unknown Common QR code.');
  END IF;

  IF v_batch.status <> 'active' THEN
    IF v_batch.status = 'completed' THEN
      RETURN jsonb_build_object('status', 'completed', 'batch', to_jsonb(v_batch));
    END IF;
    RETURN jsonb_build_object(
      'status', 'denied',
      'reason', format('This Common QR batch is %s and cannot be used.', v_batch.status)
    );
  END IF;

  -- Return unsaved holds to the queue after their 15 minute reservation expires.
  UPDATE public.batch_card_setups
  SET setup_status = 'pending',
      reserved_by_uid = NULL,
      reserved_at = NULL,
      reservation_id = NULL,
      reservation_expires_at = NULL,
      updated_at = now()
  WHERE batch_id = v_batch.id
    AND setup_status = 'in_progress'
    AND (reservation_expires_at IS NULL OR reservation_expires_at <= now());

  -- Resume an unexpired hold (page refresh, retry) instead of skipping a card.
  SELECT * INTO v_setup
  FROM public.batch_card_setups
  WHERE batch_id = v_batch.id
    AND retailer_uid = v_uid
    AND setup_status = 'in_progress'
    AND reservation_expires_at > now()
  ORDER BY sequence_number
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    SELECT * INTO v_card FROM public.cards WHERE id = v_setup.card_id;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'status', 'card',
        'batch', to_jsonb(v_batch),
        'card', to_jsonb(v_card),
        'setup', to_jsonb(v_setup)
      );
    END IF;
  END IF;

  -- Claim the lowest-sequence pending card.
  SELECT * INTO v_setup
  FROM public.batch_card_setups
  WHERE batch_id = v_batch.id
    AND retailer_uid = v_uid
    AND setup_status = 'pending'
  ORDER BY sequence_number
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    SELECT * INTO v_card FROM public.cards WHERE id = v_setup.card_id;
    IF FOUND
      AND v_card.status = 'Assigned'
      AND v_card.assigned_retailer_uid = v_uid
      AND v_card.assigned_retailer_id = v_batch.retailer_id
    THEN
      v_reservation := 'res_' || replace(gen_random_uuid()::text, '-', '');
      UPDATE public.batch_card_setups
      SET setup_status = 'in_progress',
          reserved_by_uid = v_uid,
          reserved_at = now(),
          reservation_id = v_reservation,
          reservation_expires_at = now() + interval '15 minutes',
          updated_at = now()
      WHERE id = v_setup.id
      RETURNING * INTO v_setup;

      RETURN jsonb_build_object(
        'status', 'card',
        'batch', to_jsonb(v_batch),
        'card', to_jsonb(v_card),
        'setup', to_jsonb(v_setup)
      );
    END IF;
  END IF;

  -- Nothing claimable: either every card is configured or a hold is active elsewhere.
  IF NOT EXISTS (
    SELECT 1 FROM public.batch_card_setups
    WHERE batch_id = v_batch.id AND setup_status <> 'configured'
  ) THEN
    UPDATE public.common_qr_batches
    SET status = 'completed',
        configured_count = total_cards,
        pending_count = 0,
        updated_at = now(),
        last_activity_at = now()
    WHERE id = v_batch.id
    RETURNING * INTO v_batch;

    RETURN jsonb_build_object('status', 'completed', 'batch', to_jsonb(v_batch));
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.batch_card_setups
    WHERE batch_id = v_batch.id AND setup_status = 'in_progress'
  ) THEN
    RETURN jsonb_build_object(
      'status', 'busy',
      'reason', 'Another card setup in this batch is still in progress. Finish it or wait for the hold to expire.'
    );
  END IF;

  RETURN jsonb_build_object(
    'status', 'busy',
    'reason', 'No pending cards available right now. Please try again shortly.'
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. RETAILER: COMPLETE ONE CARD SETUP (AFTER ACTIVATION IS SAVED)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.complete_batch_card_setup(
  p_token_hash TEXT,
  p_card_id TEXT,
  p_reservation_id TEXT,
  p_audit_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_batch public.common_qr_batches;
  v_setup public.batch_card_setups;
  v_card RECORD;
  v_configured INT;
  v_pending INT;
  v_failed INT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_batch
  FROM public.common_qr_batches
  WHERE common_qr_token_hash = p_token_hash AND retailer_uid = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid Common QR.';
  END IF;
  IF v_batch.status NOT IN ('active', 'completed') THEN
    RAISE EXCEPTION 'This Common QR batch is % and cannot be updated.', v_batch.status;
  END IF;

  SELECT * INTO v_setup
  FROM public.batch_card_setups
  WHERE batch_id = v_batch.id AND card_id = p_card_id AND retailer_uid = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Setup record not found for this card.';
  END IF;

  IF v_setup.reservation_id IS DISTINCT FROM p_reservation_id THEN
    RAISE EXCEPTION 'Reservation mismatch. Please rescan the Common QR.';
  END IF;

  IF v_setup.setup_status = 'configured' THEN
    RETURN jsonb_build_object('ok', true, 'batch', to_jsonb(v_batch));
  END IF;
  IF v_setup.setup_status <> 'in_progress' THEN
    RAISE EXCEPTION 'Card is not in progress.';
  END IF;

  -- Progress may only advance after the card activation was actually saved.
  SELECT id, status, activated_by_uid INTO v_card FROM public.cards WHERE id = p_card_id;
  IF NOT FOUND OR v_card.status <> 'Activated' OR v_card.activated_by_uid IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Card activation must be saved before batch progress can advance.';
  END IF;

  UPDATE public.batch_card_setups
  SET setup_status = 'configured',
      configured_at = now(),
      configured_by_uid = v_uid,
      reservation_expires_at = NULL,
      updated_at = now()
  WHERE id = v_setup.id;

  SELECT
    count(*) FILTER (WHERE setup_status = 'configured'),
    count(*) FILTER (WHERE setup_status IN ('pending', 'in_progress')),
    count(*) FILTER (WHERE setup_status = 'failed')
  INTO v_configured, v_pending, v_failed
  FROM public.batch_card_setups
  WHERE batch_id = v_batch.id;

  UPDATE public.common_qr_batches
  SET configured_count = v_configured,
      pending_count = v_pending,
      failed_count = v_failed,
      status = CASE WHEN v_configured >= total_cards THEN 'completed' ELSE 'active' END,
      updated_at = now(),
      last_activity_at = now()
  WHERE id = v_batch.id
  RETURNING * INTO v_batch;

  INSERT INTO public.audit_logs (
    id, actor_uid, actor_role, action_type, target_entity_type,
    target_entity_id, summary, reference_id
  ) VALUES (
    p_audit_id, v_uid, 'retailer', 'common_qr_card_configured',
    'common_qr_batch', v_batch.id,
    left(format('Card %s configured via Common QR batch %s', v_setup.card_code, v_batch.batch_code), 400),
    p_card_id
  ) ON CONFLICT (id) DO NOTHING;

  RETURN jsonb_build_object('ok', true, 'batch', to_jsonb(v_batch));
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. OWNER: REVOKE A BATCH
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.revoke_common_qr_batch(
  p_batch_id TEXT,
  p_audit_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_batch public.common_qr_batches;
BEGIN
  IF NOT public.is_owner() THEN
    RAISE EXCEPTION 'Only the owner can revoke Common QR batches.';
  END IF;

  UPDATE public.common_qr_batches
  SET status = 'revoked', updated_at = now(), last_activity_at = now()
  WHERE id = p_batch_id
  RETURNING * INTO v_batch;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Batch not found.';
  END IF;

  UPDATE public.batch_card_setups
  SET setup_status = CASE WHEN setup_status = 'in_progress' THEN 'pending' ELSE setup_status END,
      reserved_by_uid = NULL,
      reserved_at = NULL,
      reservation_id = NULL,
      reservation_expires_at = NULL,
      updated_at = now()
  WHERE batch_id = p_batch_id AND setup_status = 'in_progress';

  INSERT INTO public.audit_logs (
    id, actor_uid, actor_role, action_type, target_entity_type,
    target_entity_id, summary
  ) VALUES (
    p_audit_id, v_uid, 'owner', 'common_qr_batch_revoked',
    'common_qr_batch', p_batch_id,
    left(format('Revoked Common QR batch %s', v_batch.batch_code), 400)
  ) ON CONFLICT (id) DO NOTHING;

  RETURN to_jsonb(v_batch);
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. EXECUTE GRANTS
-- ----------------------------------------------------------------------------

REVOKE EXECUTE ON FUNCTION public.create_common_qr_batch(TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.reserve_next_batch_card(TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.complete_batch_card_setup(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.revoke_common_qr_batch(TEXT, TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.create_common_qr_batch(TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_next_batch_card(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_batch_card_setup(TEXT, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_common_qr_batch(TEXT, TEXT) TO authenticated;
