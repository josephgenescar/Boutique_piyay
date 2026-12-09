-- Apply after supabase-schema-marketplace-ledger.sql.

DROP POLICY IF EXISTS "Public can view active seller profiles" ON public.profiles;
DROP POLICY IF EXISTS "Tout moun ka we machann" ON public.profiles;
DROP POLICY IF EXISTS "Tout moun ka wè machann" ON public.profiles;
DROP POLICY IF EXISTS "lek_piblik_profiles" ON public.profiles;
DROP POLICY IF EXISTS "profiles_select_policy" ON public.profiles;
DROP POLICY IF EXISTS "Users can view own profile" ON public.profiles;
CREATE POLICY "Users can view own profile" ON public.profiles
  FOR SELECT TO authenticated USING (id = auth.uid());
DROP POLICY IF EXISTS "Restrict direct profile reads" ON public.profiles;
CREATE POLICY "Restrict direct profile reads" ON public.profiles
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (id = auth.uid() OR public.is_boutique_admin());
DROP POLICY IF EXISTS "Deny anonymous profile reads" ON public.profiles;
CREATE POLICY "Deny anonymous profile reads" ON public.profiles
  AS RESTRICTIVE FOR SELECT TO anon USING (false);

CREATE OR REPLACE VIEW public.public_seller_profiles
WITH (security_barrier = true) AS
SELECT id, shop_name, is_active_seller, whatsapp, whatsapp_number,
       address, avatar_url, facebook_url, seller_zone
FROM public.profiles
WHERE is_active_seller = true;
ALTER VIEW public.public_seller_profiles OWNER TO postgres;
GRANT SELECT ON public.public_seller_profiles TO anon, authenticated;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS shipped_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivery_proof_status text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS delivery_proof_submitted_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivery_proof_rejection_reason text;

ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_delivery_proof_status_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_delivery_proof_status_check
  CHECK (delivery_proof_status IN ('none', 'pending', 'approved', 'rejected', 'customer_confirmed'));

CREATE TABLE IF NOT EXISTS public.order_delivery_proofs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  supplier_id uuid NOT NULL REFERENCES public.profiles(id),
  storage_path text NOT NULL UNIQUE,
  mime_type text NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'customer_confirmed')),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  resolved_by uuid REFERENCES public.profiles(id),
  resolved_at timestamptz,
  rejection_reason text
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_order_delivery_proofs_one_pending
  ON public.order_delivery_proofs(order_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_order_delivery_proofs_order_submitted
  ON public.order_delivery_proofs(order_id, submitted_at DESC);

ALTER TABLE public.order_delivery_proofs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_delivery_proofs FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.order_delivery_proofs TO service_role;

INSERT INTO storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
VALUES ('delivery-proofs', 'delivery-proofs', false, 4194304, ARRAY['image/png', 'image/jpeg', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = 4194304,
  allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/webp'];

CREATE OR REPLACE FUNCTION public.set_marketplace_order_status(
  p_order_id uuid, p_supplier_id uuid, p_status text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_group text;
BEGIN
  IF p_status <> 'shipped' THEN
    RAISE EXCEPTION 'Only shipped status can be set by the supplier';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM profiles
    WHERE id = p_supplier_id AND role = 'seller' AND is_active_seller = true
  ) THEN
    RAISE EXCEPTION 'Active supplier account required';
  END IF;

  UPDATE orders
  SET order_status = 'shipped', status = 'shipped', shipped_at = now(), updated_at = now()
  WHERE id = p_order_id AND seller_id = p_supplier_id
    AND (
      (order_status = 'paid' AND payment_status = 'paid')
      OR (order_status = 'pending' AND payment_method = 'cash' AND payment_status = 'pending_payment')
    )
  RETURNING order_group_id INTO v_group;
  IF v_group IS NULL THEN
    RAISE EXCEPTION 'Order not found or not eligible for shipping';
  END IF;

  UPDATE order_items SET item_status = 'shipped' WHERE order_id = p_order_id;
  INSERT INTO audit_log(actor_id, action, entity_type, entity_id, details)
  VALUES (p_supplier_id, 'seller_order_shipped', 'order', p_order_id::text,
    jsonb_build_object('order_group_id', v_group));
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_marketplace_delivery_proof(
  p_order_id uuid, p_supplier_id uuid, p_storage_path text, p_mime_type text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_order orders%ROWTYPE;
  v_proof_id uuid := gen_random_uuid();
BEGIN
  IF p_supplier_id IS NULL
    OR (auth.role() <> 'service_role' AND p_supplier_id <> auth.uid()) THEN
    RAISE EXCEPTION 'Supplier identity mismatch';
  END IF;
  IF p_storage_path !~ ('^' || p_order_id::text || '/[0-9a-f-]+\.(png|jpg|webp)$')
    OR p_mime_type NOT IN ('image/png', 'image/jpeg', 'image/webp') THEN
    RAISE EXCEPTION 'Invalid delivery proof';
  END IF;

  SELECT * INTO v_order FROM orders
  WHERE id = p_order_id AND seller_id = p_supplier_id
  FOR UPDATE;
  IF NOT FOUND
    OR v_order.order_status <> 'shipped'
    OR NOT (
      v_order.payment_status = 'paid'
      OR (v_order.payment_method = 'cash' AND v_order.payment_status = 'pending_payment')
    ) THEN
    RAISE EXCEPTION 'Only an eligible shipped order can receive delivery proof';
  END IF;
  IF v_order.delivery_proof_status = 'pending'
    OR v_order.delivery_proof_status IN ('approved', 'customer_confirmed') THEN
    RAISE EXCEPTION 'This order already has a resolved or pending delivery proof';
  END IF;

  INSERT INTO order_delivery_proofs(id, order_id, supplier_id, storage_path, mime_type)
  VALUES (v_proof_id, p_order_id, p_supplier_id, p_storage_path, p_mime_type);
  UPDATE orders
  SET delivery_proof_status = 'pending',
      delivery_proof_submitted_at = now(),
      delivery_proof_rejection_reason = NULL,
      updated_at = now()
  WHERE id = p_order_id;
  INSERT INTO audit_log(actor_id, action, entity_type, entity_id, details)
  VALUES (p_supplier_id, 'seller_delivery_proof_submitted', 'order', p_order_id::text,
    jsonb_build_object('order_group_id', v_order.order_group_id, 'proof_id', v_proof_id));
  RETURN v_proof_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_marketplace_delivery_proof(
  p_proof_id uuid, p_admin_id uuid, p_action text, p_reason text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_proof order_delivery_proofs%ROWTYPE;
  v_order orders%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = p_admin_id AND role = 'admin') THEN
    RAISE EXCEPTION 'Admin required';
  END IF;
  IF auth.role() <> 'service_role' AND p_admin_id <> auth.uid() THEN
    RAISE EXCEPTION 'Admin identity mismatch';
  END IF;
  IF p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'Invalid delivery review action';
  END IF;
  IF p_action = 'reject' AND length(trim(COALESCE(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'Rejection reason is required';
  END IF;

  SELECT * INTO v_proof FROM order_delivery_proofs WHERE id = p_proof_id FOR UPDATE;
  IF NOT FOUND OR v_proof.status <> 'pending' THEN
    RAISE EXCEPTION 'Delivery proof is not awaiting review';
  END IF;
  SELECT * INTO v_order FROM orders WHERE id = v_proof.order_id FOR UPDATE;
  IF NOT FOUND OR v_order.order_status <> 'shipped' THEN
    RAISE EXCEPTION 'Order is no longer awaiting delivery review';
  END IF;

  IF p_action = 'approve' THEN
    UPDATE order_delivery_proofs
    SET status = 'approved', resolved_by = p_admin_id, resolved_at = now()
    WHERE id = p_proof_id;
    UPDATE orders
    SET order_status = 'delivered', status = 'delivered', delivered_at = now(),
        delivery_proof_status = 'approved', delivery_proof_rejection_reason = NULL,
        updated_at = now()
    WHERE id = v_order.id;
    UPDATE order_items SET item_status = 'delivered' WHERE order_id = v_order.id;
  ELSE
    UPDATE order_delivery_proofs
    SET status = 'rejected', resolved_by = p_admin_id, resolved_at = now(),
        rejection_reason = trim(p_reason)
    WHERE id = p_proof_id;
    UPDATE orders
    SET delivery_proof_status = 'rejected',
        delivery_proof_rejection_reason = trim(p_reason),
        updated_at = now()
    WHERE id = v_order.id;
  END IF;

  INSERT INTO audit_log(actor_id, action, entity_type, entity_id, details)
  VALUES (p_admin_id, 'delivery_proof_' || p_action, 'order', v_order.id::text,
    jsonb_build_object('order_group_id', v_order.order_group_id, 'proof_id', p_proof_id, 'reason', NULLIF(trim(COALESCE(p_reason, '')), '')));
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_marketplace_delivery(p_order_id uuid, p_customer_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_group text;
BEGIN
  IF p_customer_id <> auth.uid() AND auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'Customer identity mismatch';
  END IF;
  UPDATE orders
  SET order_status = 'delivered', status = 'delivered', delivered_at = now(),
      delivery_proof_status = 'customer_confirmed',
      delivery_proof_rejection_reason = NULL,
      updated_at = now()
  WHERE id = p_order_id AND buyer_id = p_customer_id AND order_status = 'shipped'
    AND (
      payment_status = 'paid'
      OR (payment_method = 'cash' AND payment_status = 'pending_payment')
    )
  RETURNING order_group_id INTO v_group;
  IF v_group IS NULL THEN
    RAISE EXCEPTION 'Order not found or not shipped';
  END IF;

  UPDATE order_items SET item_status = 'delivered' WHERE order_id = p_order_id;
  UPDATE order_delivery_proofs
  SET status = 'customer_confirmed', resolved_by = p_customer_id, resolved_at = now()
  WHERE order_id = p_order_id AND status = 'pending';
  INSERT INTO audit_log(actor_id, action, entity_type, entity_id, details)
  VALUES (p_customer_id, 'delivery_confirmed', 'order', p_order_id::text,
    jsonb_build_object('order_group_id', v_group, 'source', 'customer'));
END;
$$;

CREATE OR REPLACE FUNCTION public.release_delivered_ledger_entries()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_days integer;
  v_count integer;
BEGIN
  SELECT refund_hold_days INTO v_days FROM payment_settings WHERE id = true;
  WITH released AS (
    INSERT INTO ledger_entry_events(ledger_entry_id, status, note)
    SELECT ledger.id, 'available', 'Refund hold elapsed after confirmed delivery'
    FROM ledger_entries ledger
    JOIN order_items item ON item.id = ledger.order_item_id
    JOIN orders order_row ON order_row.id = item.order_id
    WHERE ledger.status = 'pending'
      AND ledger.account_type IN ('supplier', 'affiliate')
      AND order_row.order_status = 'delivered'
      AND COALESCE(order_row.delivered_at, order_row.updated_at)
        <= now() - make_interval(days => COALESCE(v_days, 5))
      AND NOT EXISTS (
        SELECT 1 FROM ledger_entry_events event
        WHERE event.ledger_entry_id = ledger.id
      )
    ON CONFLICT DO NOTHING
    RETURNING id
  )
  SELECT count(*) INTO v_count FROM released;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_marketplace_delivery_proof(uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_marketplace_delivery_proof(uuid, uuid, text, text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.submit_manual_payment(
  p_order_group_id text, p_customer_phone text, p_provider_transaction_id text, p_payment_proof_path text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_payment marketplace_payments%ROWTYPE;
BEGIN
  SELECT * INTO v_payment FROM marketplace_payments WHERE order_group_id = p_order_group_id FOR UPDATE;
  IF NOT FOUND OR v_payment.customer_phone <> p_customer_phone THEN
    RAISE EXCEPTION 'Order not found';
  END IF;
  IF v_payment.payment_method NOT IN ('moncash', 'natcash') THEN
    RAISE EXCEPTION 'Payment cannot be submitted';
  END IF;
  IF length(trim(p_provider_transaction_id)) < 4 THEN
    RAISE EXCEPTION 'Invalid transaction ID';
  END IF;
  IF v_payment.payment_status = 'pending_verification'
    AND v_payment.provider_transaction_id = trim(p_provider_transaction_id) THEN
    RETURN;
  END IF;
  IF v_payment.payment_status <> 'pending_payment' THEN
    RAISE EXCEPTION 'Payment cannot be submitted';
  END IF;
  IF v_payment.expires_at <= now() THEN
    UPDATE marketplace_payments SET payment_status = 'expired', updated_at = now()
    WHERE order_group_id = p_order_group_id;
    UPDATE orders SET payment_status = 'expired', status = 'expired'
    WHERE order_group_id = p_order_group_id;
    RAISE EXCEPTION 'Payment window expired';
  END IF;

  UPDATE marketplace_payments
  SET provider_transaction_id = trim(p_provider_transaction_id),
      payment_proof_path = p_payment_proof_path,
      payment_status = 'pending_verification',
      updated_at = now()
  WHERE order_group_id = p_order_group_id;
  UPDATE orders
  SET provider_transaction_id = trim(p_provider_transaction_id),
      payment_proof_path = p_payment_proof_path,
      payment_status = 'pending_verification',
      status = 'pending_verification',
      updated_at = now()
  WHERE order_group_id = p_order_group_id;
  INSERT INTO audit_log(actor_id, action, entity_type, entity_id, details)
  VALUES (v_payment.customer_id, 'payment_submitted', 'payment', p_order_group_id,
    jsonb_build_object('provider_transaction_id', trim(p_provider_transaction_id), 'amount', v_payment.expected_amount));
END;
$$;

REVOKE ALL ON FUNCTION public.review_marketplace_delivery_proof(uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.review_marketplace_delivery_proof(uuid, uuid, text, text)
  TO service_role;
