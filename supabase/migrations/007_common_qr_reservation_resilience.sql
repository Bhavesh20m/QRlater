-- ============================================================================
-- 007: Common QR reservation resilience
-- When the Owner reassigns a pending card to another retailer (or it is no
-- longer Assigned), the batch marks that setup failed and continues with the
-- next pending card instead of blocking the queue forever.
-- ============================================================================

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
  v_configured INT;
  v_pending INT;
  v_failed INT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  -- Serialize reservations per batch: one tab/session at a time.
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

  -- Resume an unexpired hold (page refresh / retry) instead of skipping a card.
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
    IF FOUND
      AND v_card.status = 'Assigned'
      AND v_card.assigned_retailer_uid = v_uid
      AND v_card.assigned_retailer_id = v_batch.retailer_id
    THEN
      RETURN jsonb_build_object(
        'status', 'card',
        'batch', to_jsonb(v_batch),
        'card', to_jsonb(v_card),
        'setup', to_jsonb(v_setup)
      );
    END IF;

    -- The held card was reassigned away while in progress.
    UPDATE public.batch_card_setups
    SET setup_status = 'failed',
        failure_reason = 'Card is no longer assigned to this retailer.',
        reservation_id = NULL,
        reservation_expires_at = NULL,
        updated_at = now()
    WHERE id = v_setup.id;
  END IF;

  -- Walk pending setups in sequence, failing any that were reassigned away.
  LOOP
    SELECT * INTO v_setup
    FROM public.batch_card_setups
    WHERE batch_id = v_batch.id
      AND retailer_uid = v_uid
      AND setup_status = 'pending'
    ORDER BY sequence_number
    LIMIT 1
    FOR UPDATE;

    EXIT WHEN NOT FOUND;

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

      -- A card claim may have skipped reassigned cards: sync the failed counter
      -- before returning so Owner monitoring is correct immediately.
      SELECT count(*) FILTER (WHERE setup_status = 'failed')
      INTO v_failed
      FROM public.batch_card_setups
      WHERE batch_id = v_batch.id;
      IF v_failed <> v_batch.failed_count THEN
        UPDATE public.common_qr_batches
        SET failed_count = v_failed, updated_at = now()
        WHERE id = v_batch.id;
        v_batch.failed_count := v_failed;
      END IF;

      RETURN jsonb_build_object(
        'status', 'card',
        'batch', to_jsonb(v_batch),
        'card', to_jsonb(v_card),
        'setup', to_jsonb(v_setup)
      );
    END IF;

    UPDATE public.batch_card_setups
    SET setup_status = 'failed',
        failure_reason = 'Card is no longer assigned to this retailer.',
        updated_at = now()
    WHERE id = v_setup.id;
  END LOOP;

  -- Recompute live counters after processing failures.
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
      status = CASE WHEN v_pending = 0 AND v_failed = 0 AND v_configured >= total_cards THEN 'completed' ELSE 'active' END,
      updated_at = now(),
      last_activity_at = now()
  WHERE id = v_batch.id
  RETURNING * INTO v_batch;

  IF v_batch.status = 'completed' THEN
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

  IF v_failed > 0 THEN
    RETURN jsonb_build_object(
      'status', 'busy',
      'reason', 'No pending cards remain. Some cards were reassigned away from this retailer; ask the Owner to review this batch.'
    );
  END IF;

  RETURN jsonb_build_object(
    'status', 'busy',
    'reason', 'No pending cards available right now. Please try again shortly.'
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reserve_next_batch_card(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reserve_next_batch_card(TEXT) TO authenticated;
