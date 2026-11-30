-- ============================================================================
-- 006: Common QR batch controls
-- * Raise a batch limit from 500 to 1,000 assigned cards.
-- * Owner-only suspend / reactivate for an eligible batch.
-- Hero note: create_common_qr_batch is re-created with the higher limit.
-- ============================================================================

ALTER TABLE public.common_qr_batches
  DROP CONSTRAINT IF EXISTS common_qr_batches_total_cards_check;
ALTER TABLE public.common_qr_batches
  ADD CONSTRAINT common_qr_batches_total_cards_check
  CHECK (total_cards >= 1 AND total_cards <= 1000);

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
  IF array_length(p_card_ids, 1) > 1000 THEN
    RAISE EXCEPTION 'A batch cannot exceed 1000 cards.';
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
    p_batch_id || '-s' || lpad(u.ord::text, 4, '0'),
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

CREATE OR REPLACE FUNCTION public.set_common_qr_batch_status(
  p_batch_id TEXT,
  p_status TEXT,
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
    RAISE EXCEPTION 'Only the owner can change Common QR batch status.';
  END IF;
  IF p_status NOT IN ('active', 'suspended') THEN
    RAISE EXCEPTION 'Batches can only be activated or suspended with this action.';
  END IF;

  SELECT * INTO v_batch
  FROM public.common_qr_batches
  WHERE id = p_batch_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Batch not found.';
  END IF;
  IF v_batch.status IN ('completed', 'revoked') THEN
    RAISE EXCEPTION 'A % batch cannot be suspended or reactivated.', v_batch.status;
  END IF;
  IF v_batch.status = p_status THEN
    RETURN to_jsonb(v_batch);
  END IF;

  UPDATE public.common_qr_batches
  SET status = p_status, updated_at = now(), last_activity_at = now()
  WHERE id = p_batch_id
  RETURNING * INTO v_batch;

  -- Suspending returns any unsaved hold to the queue so it is not stranded.
  IF p_status = 'suspended' THEN
    UPDATE public.batch_card_setups
    SET setup_status = 'pending',
        reserved_by_uid = NULL,
        reserved_at = NULL,
        reservation_id = NULL,
        reservation_expires_at = NULL,
        updated_at = now()
    WHERE batch_id = p_batch_id AND setup_status = 'in_progress';
  END IF;

  INSERT INTO public.audit_logs (
    id, actor_uid, actor_role, action_type, target_entity_type,
    target_entity_id, summary
  ) VALUES (
    p_audit_id, v_uid, 'owner',
    CASE WHEN p_status = 'suspended' THEN 'common_qr_batch_suspended' ELSE 'common_qr_batch_reactivated' END,
    'common_qr_batch', p_batch_id,
    left(format('%s Common QR batch %s', CASE WHEN p_status = 'suspended' THEN 'Suspended' ELSE 'Reactivated' END, v_batch.batch_code), 400)
  ) ON CONFLICT (id) DO NOTHING;

  RETURN to_jsonb(v_batch);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.set_common_qr_batch_status(TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_common_qr_batch_status(TEXT, TEXT, TEXT) TO authenticated;
