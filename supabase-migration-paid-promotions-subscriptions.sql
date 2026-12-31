BEGIN;

ALTER TABLE public.user_products
  ADD COLUMN IF NOT EXISTS affiliate_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS affiliate_commission_rate numeric(7,4) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.user_products'::regclass
      AND conname = 'user_products_affiliate_rate_check'
  ) THEN
    ALTER TABLE public.user_products
      ADD CONSTRAINT user_products_affiliate_rate_check
      CHECK (affiliate_commission_rate BETWEEN 0 AND 1);
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS public.vendor_subscriptions (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  application_id uuid UNIQUE REFERENCES public.vendor_applications(id) ON DELETE SET NULL,
  referred_by_affiliate_id uuid REFERENCES public.affiliates(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('trial', 'active', 'canceled')),
  trial_ends_at timestamptz NOT NULL,
  current_period_end timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_vendor_subscriptions_status_end
  ON public.vendor_subscriptions(status, trial_ends_at, current_period_end);

CREATE TABLE IF NOT EXISTS public.vendor_subscription_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  order_id text NOT NULL UNIQUE,
  expected_amount numeric(12,2) NOT NULL DEFAULT 1000 CHECK (expected_amount = 1000),
  currency text NOT NULL DEFAULT 'HTG' CHECK (currency = 'HTG'),
  payment_method text NOT NULL DEFAULT 'moncash'
    CHECK (payment_method IN ('moncash', 'natcash')),
  status text NOT NULL DEFAULT 'creating'
    CHECK (status IN ('creating', 'pending', 'paid', 'failed', 'expired')),
  payment_url text,
  provider_transaction_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_vendor_subscription_one_open_payment
  ON public.vendor_subscription_payments(user_id)
  WHERE status IN ('creating', 'pending');
CREATE INDEX IF NOT EXISTS idx_vendor_subscription_payments_user_created
  ON public.vendor_subscription_payments(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.product_promotions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.user_products(id) ON DELETE CASCADE,
  seller_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  order_id text NOT NULL UNIQUE,
  payment_provider text NOT NULL DEFAULT 'moncash'
    CHECK (payment_provider IN ('moncash', '4poch', 'tranzak')),
  payment_method text NOT NULL DEFAULT 'moncash'
    CHECK (payment_method IN ('moncash', 'natcash')),
  expected_amount numeric(12,2) NOT NULL DEFAULT 500 CHECK (expected_amount = 500),
  currency text NOT NULL DEFAULT 'HTG' CHECK (currency = 'HTG'),
  original_price numeric(12,2),
  promotional_price numeric(12,2),
  status text NOT NULL DEFAULT 'creating'
    CHECK (status IN ('creating', 'pending', 'paid', 'failed', 'expired', 'canceled', 'refunded')),
  payment_url text,
  provider_transaction_id text UNIQUE,
  paid_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.product_promotions
  ADD COLUMN IF NOT EXISTS payment_provider text NOT NULL DEFAULT 'moncash';
ALTER TABLE public.product_promotions
  ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'moncash';
ALTER TABLE public.product_promotions
  ALTER COLUMN original_price DROP NOT NULL,
  ALTER COLUMN promotional_price DROP NOT NULL;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.product_promotions'::regclass
      AND conname = 'product_promotions_payment_provider_check'
  ) THEN
    ALTER TABLE public.product_promotions
      ADD CONSTRAINT product_promotions_payment_provider_check
      CHECK (payment_provider IN ('moncash', '4poch', 'tranzak'));
  END IF;
END;
$$;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.product_promotions'::regclass
      AND conname = 'product_promotions_payment_method_check'
  ) THEN
    ALTER TABLE public.product_promotions
      ADD CONSTRAINT product_promotions_payment_method_check
      CHECK (payment_method IN ('moncash', 'natcash'));
  END IF;
END;
$$;
CREATE UNIQUE INDEX IF NOT EXISTS idx_product_promotions_one_open_per_product
  ON public.product_promotions(product_id)
  WHERE status IN ('creating', 'pending');
CREATE INDEX IF NOT EXISTS idx_product_promotions_active
  ON public.product_promotions(status, expires_at, paid_at);

CREATE OR REPLACE FUNCTION public.enforce_product_promotion_method()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  affiliate_enabled boolean;
BEGIN
  IF TG_TABLE_NAME = 'user_products' THEN
    IF NEW.affiliate_enabled IS TRUE AND EXISTS (
      SELECT 1
      FROM public.product_promotions promotion
      WHERE promotion.product_id = NEW.id
        AND (
          promotion.status IN ('creating', 'pending')
          OR (promotion.status = 'paid' AND promotion.expires_at > pg_catalog.now())
        )
    ) THEN
      RAISE EXCEPTION 'A product cannot enable affiliate sales while a paid promotion is pending or active.';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status IN ('creating', 'pending')
    OR (NEW.status = 'paid' AND NEW.expires_at > pg_catalog.now()) THEN
    SELECT product.affiliate_enabled INTO affiliate_enabled
    FROM public.user_products product
    WHERE product.id = NEW.product_id
    FOR UPDATE;
    IF affiliate_enabled IS TRUE THEN
      RAISE EXCEPTION 'Disable product affiliate sales before purchasing a homepage promotion.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_product_promotion_method() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS enforce_product_promotion_method_on_product ON public.user_products;
CREATE TRIGGER enforce_product_promotion_method_on_product
  BEFORE UPDATE OF affiliate_enabled ON public.user_products
  FOR EACH ROW EXECUTE FUNCTION public.enforce_product_promotion_method();
DROP TRIGGER IF EXISTS enforce_product_promotion_method_on_promotion ON public.product_promotions;
CREATE TRIGGER enforce_product_promotion_method_on_promotion
  BEFORE INSERT OR UPDATE OF status, product_id ON public.product_promotions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_product_promotion_method();

ALTER TABLE public.vendor_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vendor_subscription_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_promotions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.vendor_subscriptions, public.vendor_subscription_payments,
  public.product_promotions FROM PUBLIC, anon;
GRANT SELECT ON public.vendor_subscriptions, public.vendor_subscription_payments,
  public.product_promotions TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.vendor_subscriptions,
  public.vendor_subscription_payments, public.product_promotions TO service_role;

DROP POLICY IF EXISTS "Sellers read their subscription" ON public.vendor_subscriptions;
CREATE POLICY "Sellers read their subscription" ON public.vendor_subscriptions
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_boutique_admin());
DROP POLICY IF EXISTS "Sellers read their subscription payments" ON public.vendor_subscription_payments;
CREATE POLICY "Sellers read their subscription payments" ON public.vendor_subscription_payments
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_boutique_admin());
DROP POLICY IF EXISTS "Sellers read their product promotions" ON public.product_promotions;
CREATE POLICY "Sellers read their product promotions" ON public.product_promotions
  FOR SELECT TO authenticated
  USING (seller_id = auth.uid() OR public.is_boutique_admin());

CREATE OR REPLACE FUNCTION public.is_seller_subscription_current(p_seller_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.vendor_subscriptions subscription
    WHERE subscription.user_id = p_seller_id
      AND (
        (subscription.status = 'trial'
          AND pg_catalog.now() <= subscription.trial_ends_at + interval '7 days')
        OR
        (subscription.status = 'active'
          AND subscription.current_period_end IS NOT NULL
          AND pg_catalog.now() <= subscription.current_period_end + interval '7 days')
      )
  );
$$;
REVOKE ALL ON FUNCTION public.is_seller_subscription_current(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_seller_subscription_current(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.start_vendor_subscription_trial()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status = 'approved'
    AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'approved') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.vendor_registration_payments payment
      WHERE payment.id = (
        SELECT latest_payment.id
        FROM public.vendor_registration_payments latest_payment
        WHERE latest_payment.application_id = NEW.id
        ORDER BY latest_payment.created_at DESC
        LIMIT 1
      )
        AND payment.status = 'paid'
        AND payment.expected_amount = 1000
    ) THEN
      RAISE EXCEPTION 'A verified 1,000 HTG registration payment is required before subscription trial activation.';
    END IF;
    INSERT INTO public.vendor_subscriptions(
      user_id, application_id, referred_by_affiliate_id, status, trial_ends_at
    )
    VALUES (
      NEW.user_id, NEW.id, NEW.referred_by_affiliate_id, 'trial',
      pg_catalog.now() + interval '3 months'
    )
    ON CONFLICT (user_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.start_vendor_subscription_trial() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS start_vendor_subscription_trial ON public.vendor_applications;
CREATE TRIGGER start_vendor_subscription_trial
  AFTER INSERT OR UPDATE OF status ON public.vendor_applications
  FOR EACH ROW EXECUTE FUNCTION public.start_vendor_subscription_trial();

INSERT INTO public.vendor_subscriptions(user_id, application_id, referred_by_affiliate_id, status, trial_ends_at)
SELECT profile.id, application.id, application.referred_by_affiliate_id, 'trial',
       pg_catalog.now() + interval '3 months'
FROM public.profiles profile
LEFT JOIN public.vendor_applications application ON application.user_id = profile.id
WHERE profile.role = 'seller' AND profile.is_active_seller IS TRUE
ON CONFLICT (user_id) DO NOTHING;

CREATE OR REPLACE VIEW public.marketplace_public_products AS
SELECT
  product.id,
  product.seller_id,
  product.title,
  product.description,
  product.category,
  product.price AS price,
  product.old_price AS old_price,
  product.stock,
  product.image_url,
  product.is_flash_sale,
  product.flash_start_at,
  product.is_boosted,
  product.boost_expires_at,
  product.is_approved,
  product.created_at,
  product.affiliate_enabled,
  product.affiliate_commission_rate,
  promotion.id IS NOT NULL AS has_paid_promotion,
  promotion.expires_at AS paid_promotion_expires_at
FROM public.user_products product
JOIN public.profiles seller ON seller.id = product.seller_id
JOIN public.vendor_subscriptions subscription ON subscription.user_id = seller.id
LEFT JOIN LATERAL (
  SELECT active_promotion.id, active_promotion.expires_at
  FROM public.product_promotions active_promotion
  WHERE active_promotion.product_id = product.id
    AND active_promotion.status = 'paid'
    AND active_promotion.paid_at IS NOT NULL
    AND active_promotion.expires_at > pg_catalog.now()
  ORDER BY active_promotion.paid_at DESC
  LIMIT 1
) promotion ON true
WHERE product.is_approved IS TRUE
  AND seller.is_active_seller IS TRUE
  AND (
    (subscription.status = 'trial'
      AND pg_catalog.now() <= subscription.trial_ends_at + interval '7 days')
    OR
    (subscription.status = 'active'
      AND subscription.current_period_end IS NOT NULL
      AND pg_catalog.now() <= subscription.current_period_end + interval '7 days')
  );

CREATE OR REPLACE VIEW public.active_paid_promotional_products AS
SELECT DISTINCT ON (promotion.product_id)
  promotion.id AS promotion_id,
  promotion.product_id,
  promotion.seller_id,
  product.title,
  product.category,
  product.image_url,
  product.stock,
  seller.shop_name,
  product.price AS original_price,
  product.price AS promotional_price,
  0::integer AS discount_percent,
  promotion.paid_at,
  promotion.expires_at,
  product.price AS product_price
FROM public.product_promotions promotion
JOIN public.user_products product ON product.id = promotion.product_id
JOIN public.profiles seller ON seller.id = promotion.seller_id
JOIN public.vendor_subscriptions subscription ON subscription.user_id = seller.id
WHERE promotion.status = 'paid'
  AND promotion.paid_at IS NOT NULL
  AND promotion.expires_at > pg_catalog.now()
  AND product.is_approved IS TRUE
  AND product.stock > 0
  AND product.seller_id = promotion.seller_id
  AND seller.is_active_seller IS TRUE
  AND (
    (subscription.status = 'trial'
      AND pg_catalog.now() <= subscription.trial_ends_at + interval '7 days')
    OR
    (subscription.status = 'active'
      AND subscription.current_period_end IS NOT NULL
      AND pg_catalog.now() <= subscription.current_period_end + interval '7 days')
  )
ORDER BY promotion.product_id, promotion.paid_at DESC;

GRANT SELECT ON public.marketplace_public_products, public.active_paid_promotional_products
  TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.confirm_vendor_subscription_payment(
  p_order_id text,
  p_provider_transaction_id text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  payment_row public.vendor_subscription_payments%ROWTYPE;
  subscription_row public.vendor_subscriptions%ROWTYPE;
  period_start timestamptz;
BEGIN
  IF auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required';
  END IF;
  SELECT * INTO payment_row
  FROM public.vendor_subscription_payments
  WHERE order_id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Subscription payment not found'; END IF;
  IF payment_row.status = 'paid'
    AND payment_row.provider_transaction_id = p_provider_transaction_id THEN
    RETURN;
  END IF;
  IF payment_row.status <> 'pending'
    OR payment_row.expected_amount <> 1000
    OR length(trim(COALESCE(p_provider_transaction_id, ''))) < 4 THEN
    RAISE EXCEPTION 'Subscription payment is invalid';
  END IF;
  SELECT * INTO subscription_row
  FROM public.vendor_subscriptions
  WHERE user_id = payment_row.user_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vendor subscription not found'; END IF;

  UPDATE public.vendor_subscription_payments
  SET status = 'paid', provider_transaction_id = trim(p_provider_transaction_id),
      paid_at = pg_catalog.now(), updated_at = pg_catalog.now()
  WHERE id = payment_row.id;

  period_start := GREATEST(
    COALESCE(subscription_row.current_period_end, subscription_row.trial_ends_at),
    pg_catalog.now()
  );
  UPDATE public.vendor_subscriptions
  SET status = 'active',
      current_period_end = period_start + interval '1 month',
      updated_at = pg_catalog.now()
  WHERE user_id = payment_row.user_id;

  INSERT INTO public.ledger_entries(
    entry_type, account_type, account_id, amount, status, idempotency_key, note
  )
  VALUES (
    'adjustment', 'platform', NULL,
    CASE WHEN subscription_row.referred_by_affiliate_id IS NULL THEN 1000 ELSE 900 END,
    'available', 'vendor-subscription-revenue:' || payment_row.id::text,
    'vendor_subscription_revenue: verified 1,000 HTG monthly subscription; net platform amount after referral share'
  )
  ON CONFLICT (idempotency_key) DO NOTHING;

  IF subscription_row.referred_by_affiliate_id IS NOT NULL THEN
    INSERT INTO public.ledger_entries(
      entry_type, account_type, account_id, amount, status, idempotency_key, note
    )
    VALUES (
      'affiliate_commission', 'affiliate', subscription_row.referred_by_affiliate_id,
      100, 'available', 'vendor-subscription-affiliate:' || payment_row.id::text,
      '10% referral share from a verified 1,000 HTG vendor subscription renewal'
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.confirm_vendor_subscription_payment(text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_vendor_subscription_payment(text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.confirm_product_promotion_payment(
  p_order_id text,
  p_provider_transaction_id text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  promotion_row public.product_promotions%ROWTYPE;
BEGIN
  IF auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required';
  END IF;
  SELECT * INTO promotion_row
  FROM public.product_promotions
  WHERE order_id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Product promotion payment not found'; END IF;
  IF promotion_row.status = 'paid'
    AND promotion_row.provider_transaction_id = p_provider_transaction_id THEN
    RETURN;
  END IF;
  IF promotion_row.status <> 'pending'
    OR promotion_row.expected_amount <> 500
    OR promotion_row.payment_provider <> 'tranzak'
    OR promotion_row.payment_method NOT IN ('moncash', 'natcash')
    OR length(trim(COALESCE(p_provider_transaction_id, ''))) < 4 THEN
    RAISE EXCEPTION 'Product promotion payment is invalid';
  END IF;
  UPDATE public.product_promotions
  SET status = 'paid',
      provider_transaction_id = trim(p_provider_transaction_id),
      paid_at = pg_catalog.now(),
      expires_at = pg_catalog.now() + interval '14 days',
      updated_at = pg_catalog.now()
  WHERE id = promotion_row.id;
  INSERT INTO public.ledger_entries(
    entry_type, account_type, account_id, amount, status, idempotency_key, note
  )
  VALUES (
    'adjustment', 'platform', NULL, 500, 'available',
    'product-promotion-revenue:' || promotion_row.id::text,
    'product_promotion_revenue: verified 500 HTG homepage placement for 14 days'
  )
  ON CONFLICT (idempotency_key) DO NOTHING;
END;
$$;
REVOKE ALL ON FUNCTION public.confirm_product_promotion_payment(text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_product_promotion_payment(text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.allocate_marketplace_item_commissions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  product_affiliate_enabled boolean;
  product_affiliate_rate numeric(7,4);
BEGIN
  SELECT affiliate_enabled, affiliate_commission_rate
  INTO product_affiliate_enabled, product_affiliate_rate
  FROM public.user_products
  WHERE id = NEW.product_id AND seller_id = NEW.supplier_id
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order product is unavailable'; END IF;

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
  NEW.supplier_net := NEW.line_total - NEW.affiliate_amount;
  IF NEW.supplier_net < 0 OR NEW.affiliate_amount < 0 THEN
    RAISE EXCEPTION 'Invalid seller affiliate allocation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS allocate_marketplace_item_commissions ON public.order_items;
CREATE TRIGGER allocate_marketplace_item_commissions
  BEFORE INSERT ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public.allocate_marketplace_item_commissions();

CREATE OR REPLACE FUNCTION public.create_marketplace_order(
  p_items jsonb, p_customer_name text, p_customer_phone text, p_customer_email text,
  p_delivery_zone text, p_delivery_address text, p_payment_method text,
  p_referral_code text DEFAULT NULL, p_customer_id uuid DEFAULT NULL, p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_group text := 'BP-' || upper(substr(encode(gen_random_bytes(5), 'hex'), 1, 10));
  v_expiry integer;
  v_affiliate uuid;
  v_method text := lower(p_payment_method);
  v_line record;
  v_order_id uuid;
  v_total numeric(12,2) := 0;
  v_items jsonb;
  v_result jsonb := '[]'::jsonb;
  v_fingerprint text;
  v_saved_fingerprint text;
  v_response jsonb;
BEGIN
  IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one product is required';
  END IF;
  IF v_method NOT IN ('moncash', 'natcash', 'cash') THEN
    RAISE EXCEPTION 'Unsupported payment method';
  END IF;
  IF length(trim(p_customer_name)) < 2 OR length(trim(p_customer_phone)) < 7 THEN
    RAISE EXCEPTION 'Customer details are invalid';
  END IF;
  IF p_customer_id IS NOT NULL AND p_customer_id <> auth.uid() AND auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'Customer identity mismatch';
  END IF;
  IF length(COALESCE(p_idempotency_key,'')) < 16 OR length(p_idempotency_key) > 100 THEN
    RAISE EXCEPTION 'Valid idempotency key required';
  END IF;

  v_fingerprint := encode(digest(jsonb_build_object(
    'items',p_items,'customer_name',p_customer_name,'customer_phone',p_customer_phone,
    'customer_email',p_customer_email,'delivery_zone',p_delivery_zone,
    'delivery_address',p_delivery_address,'payment_method',v_method,
    'referral_code',p_referral_code,'customer_id',p_customer_id
  )::text,'sha256'),'hex');
  PERFORM pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 0));
  SELECT request_fingerprint, response INTO v_saved_fingerprint, v_response
  FROM public.order_creation_requests
  WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_saved_fingerprint <> v_fingerprint THEN
      RAISE EXCEPTION 'Idempotency key was reused for different checkout data';
    END IF;
    RETURN v_response;
  END IF;

  SELECT payment_expiry_hours INTO v_expiry
  FROM public.payment_settings WHERE id = true;
  v_expiry := COALESCE(v_expiry, 24);
  IF p_referral_code IS NOT NULL THEN
    SELECT id INTO v_affiliate
    FROM public.affiliates WHERE referral_code = p_referral_code LIMIT 1;
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS _cart_lines (
    product_id uuid, supplier_id uuid, title text, category text, quantity integer,
    unit_price numeric(12,2), line_total numeric(12,2), commission_rate numeric(7,4),
    commission_amount numeric(12,2), affiliate_amount numeric(12,2), supplier_net numeric(12,2)
  ) ON COMMIT DROP;
  TRUNCATE _cart_lines;

  FOR v_line IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    IF COALESCE((v_line.value->>'quantity')::integer, 0) NOT BETWEEN 1 AND 99 THEN
      RAISE EXCEPTION 'Invalid quantity';
    END IF;
    INSERT INTO _cart_lines(
      product_id, supplier_id, title, category, quantity, unit_price, line_total,
      commission_rate, commission_amount, affiliate_amount, supplier_net
    )
    SELECT product.id, product.seller_id, product.title, product.category,
      (v_line.value->>'quantity')::integer,
      product.price::numeric(12,2),
      round(product.price * (v_line.value->>'quantity')::integer, 2),
      CASE WHEN v_affiliate IS NOT NULL AND product.affiliate_enabled
        THEN product.affiliate_commission_rate ELSE 0 END,
      0, 0, 0
    FROM public.user_products product
    JOIN public.profiles seller ON seller.id = product.seller_id
    JOIN public.vendor_subscriptions subscription ON subscription.user_id = seller.id
    WHERE product.id = (v_line.value->>'product_id')::uuid
      AND product.is_approved IS TRUE
      AND seller.is_active_seller IS TRUE
      AND (
        (subscription.status = 'trial'
          AND pg_catalog.now() <= subscription.trial_ends_at + interval '7 days')
        OR
        (subscription.status = 'active'
          AND subscription.current_period_end IS NOT NULL
          AND pg_catalog.now() <= subscription.current_period_end + interval '7 days')
      )
      AND product.seller_id IS NOT NULL
      AND product.stock >= (v_line.value->>'quantity')::integer
    FOR UPDATE OF product;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Product unavailable, seller subscription expired, or insufficient stock: %',
        v_line.value->>'product_id';
    END IF;
    UPDATE _cart_lines line SET
      commission_amount = CASE WHEN v_affiliate IS NOT NULL
        THEN round(line.line_total * line.commission_rate, 2) ELSE 0 END,
      affiliate_amount = CASE WHEN v_affiliate IS NOT NULL
        THEN round(line.line_total * line.commission_rate, 2) ELSE 0 END,
      supplier_net = line.line_total - CASE WHEN v_affiliate IS NOT NULL
        THEN round(line.line_total * line.commission_rate, 2) ELSE 0 END
    WHERE line.product_id = (v_line.value->>'product_id')::uuid;
    UPDATE public.user_products
    SET stock = stock - (v_line.value->>'quantity')::integer
    WHERE id = (v_line.value->>'product_id')::uuid;
  END LOOP;

  SELECT round(sum(line_total), 2) INTO v_total FROM _cart_lines;
  INSERT INTO public.marketplace_payments(
    order_group_id, payment_reference, payment_method, expected_amount,
    customer_id, customer_phone, expires_at
  )
  VALUES (
    v_group, v_group, v_method, v_total, p_customer_id, p_customer_phone,
    pg_catalog.now() + make_interval(hours => v_expiry)
  );

  FOR v_line IN
    SELECT supplier_id, sum(line_total)::numeric(12,2) AS amount,
      jsonb_agg(jsonb_build_object(
        'product_id', product_id, 'title', title, 'quantity', quantity,
        'price', unit_price, 'line_total', line_total
      )) AS items
    FROM _cart_lines GROUP BY supplier_id
  LOOP
    v_order_id := gen_random_uuid();
    INSERT INTO public.orders(
      id, order_group_id, seller_id, product_id, buyer_id, product_title,
      customer_name, customer_email, customer_phone, amount, quantity, status,
      payment_method, payment_status, currency, shipping_address, delivery_zone,
      order_items, total_price, affiliate_id, referral_code, affiliate_commission,
      payment_reference, expires_at, order_status, total_amount
    )
    VALUES (
      v_order_id, v_group, v_line.supplier_id,
      CASE WHEN jsonb_array_length(v_line.items) = 1
        THEN (v_line.items->0->>'product_id')::uuid END,
      p_customer_id,
      CASE WHEN jsonb_array_length(v_line.items) = 1
        THEN v_line.items->0->>'title' ELSE 'Plizyè pwodwi' END,
      p_customer_name, p_customer_email, p_customer_phone, v_line.amount,
      (SELECT sum(quantity)::integer FROM _cart_lines WHERE supplier_id = v_line.supplier_id),
      'pending', v_method, 'pending_payment', 'HTG', p_delivery_address,
      p_delivery_zone, v_line.items, v_line.amount,
      CASE WHEN EXISTS (
        SELECT 1 FROM _cart_lines
        WHERE supplier_id = v_line.supplier_id AND affiliate_amount > 0
      ) THEN v_affiliate END,
      CASE WHEN EXISTS (
        SELECT 1 FROM _cart_lines
        WHERE supplier_id = v_line.supplier_id AND affiliate_amount > 0
      ) THEN p_referral_code END,
      (SELECT sum(affiliate_amount) FROM _cart_lines WHERE supplier_id = v_line.supplier_id),
      v_group, pg_catalog.now() + make_interval(hours => v_expiry), 'pending', v_total
    );

    INSERT INTO public.order_items(
      order_id, order_group_id, product_id, supplier_id, quantity, unit_price,
      line_total, commission_rate, commission_amount, affiliate_id, affiliate_rate,
      affiliate_amount, supplier_net
    )
    SELECT v_order_id, v_group, line.product_id, line.supplier_id, line.quantity,
      line.unit_price, line.line_total, line.commission_rate, line.commission_amount,
      CASE WHEN line.affiliate_amount > 0 THEN v_affiliate END,
      CASE WHEN line.affiliate_amount > 0 THEN line.commission_rate ELSE 0 END,
      line.affiliate_amount, line.supplier_net
    FROM _cart_lines line WHERE line.supplier_id = v_line.supplier_id;
    v_result := v_result || jsonb_build_array(jsonb_build_object(
      'id', v_order_id, 'seller_id', v_line.supplier_id, 'amount', v_line.amount
    ));
  END LOOP;

  v_response := jsonb_build_object(
    'order_group_id', v_group, 'payment_reference', v_group,
    'total_amount', v_total, 'currency', 'HTG',
    'expires_at', pg_catalog.now() + make_interval(hours => v_expiry),
    'orders', v_result
  );
  INSERT INTO public.order_creation_requests(idempotency_key, request_fingerprint, response)
  VALUES (p_idempotency_key, v_fingerprint, v_response);
  RETURN v_response;
END;
$$;

COMMIT;
