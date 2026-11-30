-- ============================================================================
-- Non-Destructive Migration 002: Remove Sales/Commission Processing in Activation
-- Preserves all historical tables & data without destructive DROP statements.
-- ============================================================================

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

NOTIFY pgrst, 'reload schema';
