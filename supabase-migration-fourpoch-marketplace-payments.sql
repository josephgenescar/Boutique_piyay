-- Apply after supabase-schema-marketplace-ledger.sql.
ALTER TABLE public.marketplace_payments
  ADD COLUMN IF NOT EXISTS provider_checkout_url text;

ALTER FUNCTION public.create_marketplace_order(jsonb,text,text,text,text,text,text,text,uuid,text)
  SET search_path = public, extensions, pg_temp;

CREATE OR REPLACE FUNCTION public.confirm_fourpoch_marketplace_payment(
  p_order_group_id text,
  p_payment_id text,
  p_amount numeric,
  p_currency text,
  p_payment_method text
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_payment public.marketplace_payments%ROWTYPE;
  v_item record;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required';
  END IF;

  SELECT * INTO v_payment
  FROM public.marketplace_payments
  WHERE order_group_id = p_order_group_id
  FOR UPDATE;

  IF NOT FOUND
    OR v_payment.payment_method <> 'moncash'
    OR v_payment.provider_transaction_id IS DISTINCT FROM p_payment_id
    OR upper(v_payment.currency) <> upper(COALESCE(p_currency, ''))
    OR lower(COALESCE(p_payment_method, '')) <> 'moncash'
    OR round(v_payment.expected_amount, 2) <> round(COALESCE(p_amount, 0), 2) THEN
    RAISE EXCEPTION '4Poch payment does not match the order';
  END IF;

  IF v_payment.payment_status = 'paid' THEN
    RETURN;
  END IF;
  IF v_payment.payment_status <> 'pending_payment' OR v_payment.expires_at <= now() THEN
    RAISE EXCEPTION 'Order is not awaiting a valid payment';
  END IF;

  UPDATE public.marketplace_payments
  SET payment_status = 'paid', paid_at = now(), updated_at = now()
  WHERE order_group_id = p_order_group_id;

  UPDATE public.orders
  SET payment_status = 'paid',
      status = CASE WHEN order_status IN ('shipped', 'delivered') THEN order_status ELSE 'paid' END,
      order_status = CASE WHEN order_status IN ('shipped', 'delivered') THEN order_status ELSE 'paid' END,
      paid_at = now(),
      updated_at = now()
  WHERE order_group_id = p_order_group_id;

  UPDATE public.orders
  SET provider_transaction_id = p_payment_id
  WHERE id = (
    SELECT id FROM public.orders
    WHERE order_group_id = p_order_group_id
    ORDER BY created_at, id
    LIMIT 1
  );
  UPDATE public.order_items SET item_status = 'paid' WHERE order_group_id = p_order_group_id;

  FOR v_item IN
    SELECT oi.*, o.id AS item_order_id
    FROM public.order_items oi
    JOIN public.orders o ON o.id = oi.order_id
    WHERE oi.order_group_id = p_order_group_id
  LOOP
    INSERT INTO public.ledger_entries(
      entry_type, account_type, account_id, order_id, order_item_id,
      amount, status, idempotency_key, note
    ) VALUES (
      'sale', 'platform', NULL, v_item.item_order_id, v_item.id,
      -v_item.line_total, 'available', 'sale:' || v_item.id, 'Gross sale clearing entry'
    ) ON CONFLICT (idempotency_key) DO NOTHING;

    IF v_item.commission_amount - v_item.affiliate_amount > 0 THEN
      INSERT INTO public.ledger_entries(
        entry_type, account_type, account_id, order_id, order_item_id,
        amount, status, idempotency_key, note
      ) VALUES (
        'commission', 'platform', NULL, v_item.item_order_id, v_item.id,
        v_item.commission_amount - v_item.affiliate_amount, 'available',
        'commission:' || v_item.id, 'Platform commission net of affiliate share'
      ) ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;

    IF v_item.supplier_net > 0 THEN
      INSERT INTO public.ledger_entries(
        entry_type, account_type, account_id, order_id, order_item_id,
        amount, status, idempotency_key, note
      ) VALUES (
        'supplier_credit', 'supplier', v_item.supplier_id, v_item.item_order_id, v_item.id,
        v_item.supplier_net, 'pending', 'supplier:' || v_item.id,
        'Held until delivery and refund window'
      ) ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;

    IF v_item.affiliate_id IS NOT NULL AND v_item.affiliate_amount > 0 THEN
      INSERT INTO public.ledger_entries(
        entry_type, account_type, account_id, order_id, order_item_id,
        amount, status, idempotency_key, note
      ) VALUES (
        'affiliate_commission', 'affiliate', v_item.affiliate_id, v_item.item_order_id, v_item.id,
        v_item.affiliate_amount, 'pending', 'affiliate:' || v_item.id,
        'Held until delivery and refund window'
      ) ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;
  END LOOP;

  INSERT INTO public.audit_log(actor_id, action, entity_type, entity_id, details)
  VALUES (
    NULL, 'payment_confirmed', 'payment', p_order_group_id,
    jsonb_build_object('provider', '4poch', 'provider_transaction_id', p_payment_id, 'amount', v_payment.expected_amount)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_fourpoch_marketplace_payment(text, text, numeric, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_fourpoch_marketplace_payment(text, text, numeric, text, text)
  TO service_role;
