-- ============================================================================
-- 008_common_qr_batch_delete.sql
-- Owner-only atomic deletion of Common QR batches.
--
-- Deletes the batch coordination record plus its per-card setup progress.
-- Assigned cards are NOT deleted and keep their current status/destination.
-- Common QR links for deleted batches stop resolving immediately.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.delete_common_qr_batches(
  p_batch_ids TEXT[],
  p_audit_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_batch RECORD;
  v_deleted TEXT[] := ARRAY[]::TEXT[];
BEGIN
  IF NOT public.is_owner() THEN
    RAISE EXCEPTION 'Only the owner can delete Common QR batches.';
  END IF;

  IF p_batch_ids IS NULL OR array_length(p_batch_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'Select at least one Common QR batch to delete.';
  END IF;

  IF array_length(p_batch_ids, 1) > 100 THEN
    RAISE EXCEPTION 'Delete at most 100 Common QR batches at once.';
  END IF;

  FOR v_batch IN
    SELECT *
    FROM public.common_qr_batches
    WHERE id = ANY(p_batch_ids)
    FOR UPDATE
  LOOP
    DELETE FROM public.batch_card_setups WHERE batch_id = v_batch.id;
    DELETE FROM public.common_qr_batches WHERE id = v_batch.id;

    INSERT INTO public.audit_logs (
      id, actor_uid, actor_role, action_type, target_entity_type,
      target_entity_id, summary
    ) VALUES (
      left(p_audit_id || '_' || v_batch.id, 120),
      v_uid,
      'owner',
      'common_qr_batch_deleted',
      'common_qr_batch',
      v_batch.id,
      left(
        format(
          'Deleted Common QR batch %s (%s, %s cards, %s configured, %s)',
          v_batch.batch_code,
          v_batch.retailer_name,
          v_batch.total_cards,
          v_batch.configured_count,
          v_batch.status
        ),
        400
      )
    ) ON CONFLICT (id) DO NOTHING;

    v_deleted := v_deleted || v_batch.id;
  END LOOP;

  IF array_length(v_deleted, 1) IS NULL THEN
    RAISE EXCEPTION 'Common QR batch not found. Refresh and try again.';
  END IF;

  RETURN jsonb_build_object(
    'deleted_count', array_length(v_deleted, 1),
    'deleted_ids', to_jsonb(v_deleted)
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.delete_common_qr_batches(TEXT[], TEXT) TO authenticated;

-- Make the new RPC visible to PostgREST immediately.
NOTIFY pgrst, 'reload schema';
