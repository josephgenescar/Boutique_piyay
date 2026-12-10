-- Run once in Supabase SQL Editor to apply the 20% product split and 375 HTG vendor referral commission.
BEGIN;

ALTER TABLE public.payment_settings
  ALTER COLUMN default_commission_rate SET DEFAULT 0.2000,
  ALTER COLUMN default_affiliate_rate SET DEFAULT 0.5000;
INSERT INTO public.payment_settings (id, default_commission_rate, default_affiliate_rate)
VALUES (true, 0.2000, 0.5000)
ON CONFLICT (id) DO UPDATE
SET default_commission_rate = EXCLUDED.default_commission_rate,
    default_affiliate_rate = EXCLUDED.default_affiliate_rate,
    updated_at = pg_catalog.now(),
    updated_by = NULL;

ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS commission_allocation_model text NOT NULL DEFAULT 'legacy_additive';
ALTER TABLE public.order_items
  ALTER COLUMN commission_allocation_model SET DEFAULT 'split';
ALTER TABLE public.order_items
  DROP CONSTRAINT IF EXISTS order_items_fee_allocation_check,
  DROP CONSTRAINT IF EXISTS order_items_commission_amount_nonnegative,
  DROP CONSTRAINT IF EXISTS order_items_affiliate_amount_nonnegative,
  DROP CONSTRAINT IF EXISTS order_items_supplier_net_nonnegative;
DO $$
DECLARE constraint_row record;
BEGIN
  FOR constraint_row IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.order_items'::regclass
      AND contype = 'c'
      AND (
        pg_get_constraintdef(oid) LIKE '%line_total = commission_amount + supplier_net%'
        OR pg_get_constraintdef(oid) LIKE '%affiliate_amount <= commission_amount%'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.order_items DROP CONSTRAINT %I', constraint_row.conname);
  END LOOP;
END;
$$;
ALTER TABLE public.order_items
  ADD CONSTRAINT order_items_fee_allocation_check
  CHECK (
    (commission_allocation_model = 'split'
      AND line_total = commission_amount + supplier_net
      AND affiliate_amount <= commission_amount)
    OR
    (commission_allocation_model = 'legacy_additive'
      AND line_total = commission_amount + affiliate_amount + supplier_net)
  ),
  ADD CONSTRAINT order_items_commission_amount_nonnegative CHECK (commission_amount >= 0),
  ADD CONSTRAINT order_items_affiliate_amount_nonnegative CHECK (affiliate_amount >= 0),
  ADD CONSTRAINT order_items_supplier_net_nonnegative CHECK (supplier_net >= 0);

CREATE OR REPLACE FUNCTION public.allocate_marketplace_item_commissions()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_affiliate_rate numeric(7,4);
BEGIN
  SELECT default_affiliate_rate INTO v_affiliate_rate
  FROM public.payment_settings WHERE id = true;
  v_affiliate_rate := COALESCE(v_affiliate_rate, 0.50);
  NEW.commission_allocation_model := 'split';
  NEW.affiliate_rate := CASE WHEN NEW.affiliate_id IS NULL THEN 0 ELSE v_affiliate_rate END;
  NEW.affiliate_amount := CASE
    WHEN NEW.affiliate_id IS NULL THEN 0
    ELSE round(NEW.commission_amount * v_affiliate_rate, 2)
  END;
  NEW.supplier_net := NEW.line_total - NEW.commission_amount;
  IF NEW.supplier_net < 0 THEN
    RAISE EXCEPTION 'Platform commission exceeds the product amount';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS allocate_marketplace_item_commissions ON public.order_items;
CREATE TRIGGER allocate_marketplace_item_commissions
  BEFORE INSERT ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public.allocate_marketplace_item_commissions();

CREATE OR REPLACE FUNCTION public.normalize_marketplace_commission_entry()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.entry_type = 'commission' AND NEW.order_item_id IS NOT NULL THEN
    SELECT CASE
      WHEN commission_allocation_model = 'split' THEN commission_amount - affiliate_amount
      ELSE commission_amount
    END INTO NEW.amount
    FROM public.order_items WHERE id = NEW.order_item_id;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS normalize_marketplace_commission_entry ON public.ledger_entries;
CREATE TRIGGER normalize_marketplace_commission_entry
  BEFORE INSERT ON public.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION public.normalize_marketplace_commission_entry();

DROP TRIGGER IF EXISTS record_platform_commission_for_affiliate ON public.order_items;
CREATE OR REPLACE FUNCTION public.record_platform_commission_for_affiliate()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.item_status = 'paid'
    AND OLD.item_status IS DISTINCT FROM NEW.item_status
    AND NEW.commission_allocation_model = 'legacy_additive'
    AND NEW.affiliate_id IS NOT NULL
    AND NEW.affiliate_amount >= NEW.commission_amount
    AND NEW.commission_amount > 0 THEN
    INSERT INTO public.ledger_entries(
      entry_type, account_type, account_id, order_id, order_item_id,
      amount, status, idempotency_key, note
    )
    VALUES (
      'commission', 'platform', NULL, NEW.order_id, NEW.id,
      NEW.commission_amount, 'available', 'commission:' || NEW.id,
      'Legacy platform commission for pre-split order item'
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER record_platform_commission_for_affiliate
  AFTER UPDATE OF item_status ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public.record_platform_commission_for_affiliate();

CREATE OR REPLACE FUNCTION public.review_vendor_application(
  p_application_id uuid,
  p_status text,
  p_admin_message text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  application_row public.vendor_applications%ROWTYPE;
  latest_payment public.vendor_registration_payments%ROWTYPE;
BEGIN
  IF NOT public.is_boutique_admin() THEN
    RAISE EXCEPTION 'Only administrators can review vendor applications.';
  END IF;
  IF p_status NOT IN ('approved', 'needs_info', 'rejected') THEN
    RAISE EXCEPTION 'Invalid vendor application status.';
  END IF;

  SELECT * INTO application_row
  FROM public.vendor_applications
  WHERE id = p_application_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vendor application not found.'; END IF;
  IF application_row.status IN ('approved', 'rejected') AND application_row.status <> p_status THEN
    RAISE EXCEPTION 'A final vendor decision cannot be changed.';
  END IF;

  SELECT * INTO latest_payment
  FROM public.vendor_registration_payments
  WHERE application_id = p_application_id
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF p_status = 'approved' AND (
    latest_payment.id IS NULL
    OR latest_payment.status <> 'paid'
    OR latest_payment.expected_amount <> 1000
  ) THEN
    RAISE EXCEPTION 'The 1,000 HTG vendor registration fee must be verified before approval.';
  END IF;

  UPDATE public.vendor_applications
  SET status = p_status,
      admin_message = NULLIF(BTRIM(p_admin_message), ''),
      reviewed_at = pg_catalog.now(),
      reviewed_by = auth.uid()
  WHERE id = p_application_id;

  IF p_status = 'rejected' AND latest_payment.status = 'paid' THEN
    UPDATE public.vendor_registration_payments
    SET status = 'refund_due', updated_at = now()
    WHERE id = latest_payment.id;
  END IF;

  UPDATE auth.users
  SET banned_until = CASE
    WHEN p_status = 'approved' THEN NULL
    ELSE pg_catalog.now() + interval '100 years'
  END
  WHERE id = application_row.user_id;

  IF p_status = 'approved' THEN
    UPDATE public.profiles
    SET role = 'seller',
        is_active_seller = true,
        seller_zone = COALESCE(
          NULLIF(BTRIM(application_row.seller_zone), ''),
          NULLIF(BTRIM(application_row.address), ''),
          seller_zone,
          address
        ),
        address = COALESCE(
          NULLIF(BTRIM(application_row.address), ''),
          NULLIF(BTRIM(application_row.seller_zone), ''),
          address,
          seller_zone
        )
    WHERE id = application_row.user_id;

    IF application_row.referred_by_affiliate_id IS NOT NULL THEN
      INSERT INTO public.ledger_entries(
        entry_type, account_type, account_id, amount, status, idempotency_key, note
      )
      VALUES (
        'vendor_referral_commission', 'affiliate', application_row.referred_by_affiliate_id,
        375, 'available', 'vendor-referral:' || application_row.id,
        '375 HTG (37.5%) commission for an approved vendor with verified 1,000 HTG registration payment'
      )
      ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;
  ELSE
    UPDATE public.profiles
    SET role = 'pending_seller', is_active_seller = false
    WHERE id = application_row.user_id;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.review_vendor_application(uuid,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_vendor_application(uuid,text,text) TO authenticated;

COMMIT;
