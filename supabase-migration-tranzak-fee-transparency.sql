-- Apply after supabase-migration-paid-promotions-subscriptions.sql.
-- New sales snapshot the Tranzak collection fee and keep seller-set affiliate
-- commissions separate from that fee. Payout requests snapshot their withdrawal fee.
BEGIN;

ALTER TABLE public.payment_settings
  ADD COLUMN IF NOT EXISTS tranzak_collection_fee_rate numeric(7,4) NOT NULL DEFAULT 0.0450,
  ADD COLUMN IF NOT EXISTS moncash_withdrawal_fee_rate numeric(7,4) NOT NULL DEFAULT 0.0400,
  ADD COLUMN IF NOT EXISTS natcash_withdrawal_fee_rate numeric(7,4) NOT NULL DEFAULT 0.0300;

ALTER TABLE public.payment_settings
  DROP CONSTRAINT IF EXISTS payment_settings_tranzak_collection_fee_rate_check,
  DROP CONSTRAINT IF EXISTS payment_settings_moncash_withdrawal_fee_rate_check,
  DROP CONSTRAINT IF EXISTS payment_settings_natcash_withdrawal_fee_rate_check,
  ADD CONSTRAINT payment_settings_tranzak_collection_fee_rate_check
    CHECK (tranzak_collection_fee_rate BETWEEN 0 AND 1),
  ADD CONSTRAINT payment_settings_moncash_withdrawal_fee_rate_check
    CHECK (moncash_withdrawal_fee_rate BETWEEN 0 AND 1),
  ADD CONSTRAINT payment_settings_natcash_withdrawal_fee_rate_check
    CHECK (natcash_withdrawal_fee_rate BETWEEN 0 AND 1);

ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS payment_processing_fee_rate numeric(7,4) NOT NULL DEFAULT 0
    CHECK (payment_processing_fee_rate BETWEEN 0 AND 1),
  ADD COLUMN IF NOT EXISTS payment_processing_fee numeric(12,2) NOT NULL DEFAULT 0
    CHECK (payment_processing_fee >= 0);

ALTER TABLE public.order_items
  DROP CONSTRAINT IF EXISTS order_items_fee_allocation_check,
  ADD CONSTRAINT order_items_fee_allocation_check
    CHECK (
      (commission_allocation_model = 'split'
        AND line_total = commission_amount + supplier_net + payment_processing_fee
        AND affiliate_amount <= commission_amount)
      OR
      (commission_allocation_model = 'legacy_additive'
        AND line_total = commission_amount + affiliate_amount + supplier_net + payment_processing_fee)
    );

ALTER TABLE public.payout_requests
  ADD COLUMN IF NOT EXISTS withdrawal_fee_rate numeric(7,4),
  ADD COLUMN IF NOT EXISTS withdrawal_fee_amount numeric(12,2),
  ADD COLUMN IF NOT EXISTS net_amount numeric(12,2);

ALTER TABLE public.payout_requests
  DROP CONSTRAINT IF EXISTS payout_requests_withdrawal_fee_rate_check,
  DROP CONSTRAINT IF EXISTS payout_requests_withdrawal_fee_snapshot_check,
  ADD CONSTRAINT payout_requests_withdrawal_fee_rate_check
    CHECK (withdrawal_fee_rate IS NULL OR withdrawal_fee_rate BETWEEN 0 AND 1),
  ADD CONSTRAINT payout_requests_withdrawal_fee_snapshot_check
    CHECK (
      (withdrawal_fee_amount IS NULL AND net_amount IS NULL)
      OR
      (withdrawal_fee_amount >= 0 AND net_amount >= 0
        AND round(withdrawal_fee_amount + net_amount, 2) = round(amount, 2))
    );

CREATE OR REPLACE FUNCTION public.allocate_marketplace_item_commissions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  product_affiliate_enabled boolean;
  product_affiliate_rate numeric(7,4);
  payment_method text;
  collection_fee_rate numeric(7,4);
BEGIN
  SELECT affiliate_enabled, affiliate_commission_rate
  INTO product_affiliate_enabled, product_affiliate_rate
  FROM public.user_products
  WHERE id = NEW.product_id AND seller_id = NEW.supplier_id
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order product is unavailable'; END IF;

  SELECT lower(payment.payment_method)
  INTO payment_method
  FROM public.marketplace_payments AS payment
  WHERE payment.order_group_id = NEW.order_group_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order payment method is unavailable'; END IF;

  SELECT tranzak_collection_fee_rate
  INTO collection_fee_rate
  FROM public.payment_settings
  WHERE id = true;
  collection_fee_rate := COALESCE(collection_fee_rate, 0.0450);

  IF NEW.affiliate_id IS NULL OR product_affiliate_enabled IS NOT TRUE THEN
    NEW.affiliate_id := NULL;
    NEW.affiliate_rate := 0;
  ELSE
    NEW.affiliate_rate := COALESCE(product_affiliate_rate, 0);
  END IF;

  NEW.commission_allocation_model := 'split';
  NEW.commission_rate := NEW.affiliate_rate;
  NEW.affiliate_amount := round(NEW.line_total * NEW.affiliate_rate, 2);
  NEW.commission_amount := NEW.affiliate_amount;
  NEW.payment_processing_fee := CASE
    WHEN payment_method IN ('moncash', 'natcash')
      THEN round(NEW.line_total * collection_fee_rate, 2)
    ELSE 0
  END;
  NEW.payment_processing_fee_rate := CASE
    WHEN payment_method IN ('moncash', 'natcash') THEN collection_fee_rate
    ELSE 0
  END;
  NEW.supplier_net := NEW.line_total - NEW.affiliate_amount - NEW.payment_processing_fee;
  IF NEW.supplier_net < 0 OR NEW.affiliate_amount < 0 THEN
    RAISE EXCEPTION 'Affiliate commission and payment fee exceed the product amount';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS allocate_marketplace_item_commissions ON public.order_items;
CREATE TRIGGER allocate_marketplace_item_commissions
  BEFORE INSERT ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public.allocate_marketplace_item_commissions();

CREATE OR REPLACE FUNCTION public.request_marketplace_payout(
  p_account_type text,
  p_account_id uuid,
  p_amount numeric,
  p_method text,
  p_destination text,
  p_actor_id uuid
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_min numeric(12,2);
  v_balance numeric(12,2);
  v_request uuid := gen_random_uuid();
  v_locked uuid;
  v_fee_rate numeric(7,4);
  v_fee_amount numeric(12,2);
  v_net_amount numeric(12,2);
BEGIN
  IF p_amount <= 0 OR p_amount <> round(p_amount, 2) THEN
    RAISE EXCEPTION 'Invalid payout amount';
  END IF;
  SELECT minimum_payout
  INTO v_min
  FROM public.payment_settings
  WHERE id = true;
  v_min := COALESCE(v_min, 100);
  IF p_amount < v_min THEN RAISE EXCEPTION 'Below minimum payout'; END IF;
  IF p_method NOT IN ('moncash', 'natcash', 'bank') OR length(trim(p_destination)) < 4 THEN
    RAISE EXCEPTION 'Invalid payout destination';
  END IF;

  IF p_method = 'moncash' THEN
    SELECT moncash_withdrawal_fee_rate INTO v_fee_rate FROM public.payment_settings WHERE id = true;
  ELSIF p_method = 'natcash' THEN
    SELECT natcash_withdrawal_fee_rate INTO v_fee_rate FROM public.payment_settings WHERE id = true;
  ELSE
    v_fee_rate := NULL;
  END IF;
  IF v_fee_rate IS NOT NULL THEN
    v_fee_amount := round(p_amount * v_fee_rate, 2);
    v_net_amount := p_amount - v_fee_amount;
  ELSE
    v_fee_amount := NULL;
    v_net_amount := NULL;
  END IF;

  IF p_account_type = 'supplier' THEN
    SELECT id INTO v_locked FROM public.profiles WHERE id = p_account_id FOR UPDATE;
    SELECT COALESCE(sum(l.amount), 0) INTO v_balance
    FROM public.ledger_entries AS l
    LEFT JOIN LATERAL (
      SELECT status FROM public.ledger_entry_events
      WHERE ledger_entry_id = l.id ORDER BY created_at DESC, id DESC LIMIT 1
    ) AS e ON true
    WHERE l.account_type = 'supplier' AND l.account_id = p_account_id
      AND l.entry_type IN ('supplier_credit', 'payout')
      AND (COALESCE(e.status, l.status) = 'available'
        OR (l.entry_type = 'payout' AND COALESCE(e.status, l.status) = 'paid'));
    IF v_locked IS NULL THEN RAISE EXCEPTION 'Supplier not found'; END IF;
  ELSIF p_account_type = 'affiliate' THEN
    SELECT user_id INTO v_locked FROM public.affiliates WHERE id = p_account_id FOR UPDATE;
    SELECT COALESCE(sum(l.amount), 0) INTO v_balance
    FROM public.ledger_entries AS l
    LEFT JOIN LATERAL (
      SELECT status FROM public.ledger_entry_events
      WHERE ledger_entry_id = l.id ORDER BY created_at DESC, id DESC LIMIT 1
    ) AS e ON true
    WHERE l.account_type = 'affiliate' AND l.account_id = p_account_id
      AND l.entry_type IN ('affiliate_commission', 'vendor_referral_commission', 'payout')
      AND (COALESCE(e.status, l.status) = 'available'
        OR (l.entry_type = 'payout' AND COALESCE(e.status, l.status) = 'paid'));
    IF v_locked IS NULL THEN RAISE EXCEPTION 'Affiliate not found'; END IF;
  ELSE
    RAISE EXCEPTION 'Invalid account type';
  END IF;
  IF v_balance < p_amount THEN RAISE EXCEPTION 'Insufficient available balance'; END IF;

  INSERT INTO public.payout_requests(
    id, account_type, supplier_id, affiliate_id, amount, method, destination,
    withdrawal_fee_rate, withdrawal_fee_amount, net_amount
  ) VALUES (
    v_request, p_account_type,
    CASE WHEN p_account_type = 'supplier' THEN p_account_id END,
    CASE WHEN p_account_type = 'affiliate' THEN p_account_id END,
    p_amount, p_method, trim(p_destination), v_fee_rate, v_fee_amount, v_net_amount
  );
  INSERT INTO public.ledger_entries(
    entry_type, account_type, account_id, payout_request_id, amount,
    status, idempotency_key, note
  ) VALUES
    ('payout', p_account_type, p_account_id, v_request, -p_amount, 'available',
      'payout:owner:' || v_request, 'Payout requested; gross amount reserved'),
    ('payout', 'platform', NULL, v_request, p_amount, 'available',
      'payout:platform:' || v_request, 'Platform payout clearing entry');

  INSERT INTO public.audit_log(actor_id, action, entity_type, entity_id, details)
  VALUES (
    p_actor_id, 'payout_requested', 'payout', v_request::text,
    jsonb_build_object(
      'account_type', p_account_type, 'account_id', p_account_id,
      'amount', p_amount, 'method', p_method,
      'withdrawal_fee_rate', v_fee_rate, 'withdrawal_fee_amount', v_fee_amount,
      'net_amount', v_net_amount
    )
  );
  RETURN v_request;
END;
$$;

REVOKE ALL ON FUNCTION public.request_marketplace_payout(text, uuid, numeric, text, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_marketplace_payout(text, uuid, numeric, text, text, uuid)
  TO service_role;

COMMIT;
