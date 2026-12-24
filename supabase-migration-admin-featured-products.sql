-- Apply after supabase-migration-paid-promotions-subscriptions.sql and
-- supabase-migration-fix-security-definer-views.sql.
BEGIN;

ALTER TABLE public.product_promotions
  ADD COLUMN IF NOT EXISTS payment_provider text NOT NULL DEFAULT 'moncash';

ALTER TABLE public.product_promotions
  DROP CONSTRAINT IF EXISTS product_promotions_status_check,
  DROP CONSTRAINT IF EXISTS product_promotions_payment_provider_check,
  DROP CONSTRAINT IF EXISTS product_promotions_expected_amount_check;

ALTER TABLE public.product_promotions
  ADD CONSTRAINT product_promotions_status_check
    CHECK (status IN ('creating', 'pending', 'paid', 'sponsored', 'failed', 'expired', 'canceled', 'refunded')),
  ADD CONSTRAINT product_promotions_payment_provider_check
    CHECK (payment_provider IN ('moncash', '4poch', 'admin')),
  ADD CONSTRAINT product_promotions_expected_amount_check
    CHECK (
      (payment_provider = 'admin' AND expected_amount = 0)
      OR (payment_provider IN ('moncash', '4poch') AND expected_amount = 500)
    );

DO $$
DECLARE
  existing_check text;
BEGIN
  SELECT pg_catalog.pg_get_expr(constraint_row.conbin, constraint_row.conrelid)
  INTO existing_check
  FROM pg_catalog.pg_constraint constraint_row
  WHERE constraint_row.conrelid = 'public.product_promotions'::regclass
    AND constraint_row.conname = 'product_promotions_check'
    AND constraint_row.contype = 'c';

  IF existing_check IS NOT NULL THEN
    ALTER TABLE public.product_promotions DROP CONSTRAINT product_promotions_check;
    EXECUTE pg_catalog.format(
      'ALTER TABLE public.product_promotions ADD CONSTRAINT product_promotions_check CHECK (payment_provider = %L OR (%s))',
      'admin',
      existing_check
    );
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_product_promotion_method()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = 'off'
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
          OR (promotion.status IN ('paid', 'sponsored') AND promotion.expires_at > pg_catalog.now())
        )
    ) THEN
      RAISE EXCEPTION 'A product cannot enable affiliate sales while a homepage promotion is pending or active.';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status IN ('creating', 'pending', 'sponsored')
    OR (NEW.status = 'paid' AND NEW.expires_at > pg_catalog.now()) THEN
    SELECT product.affiliate_enabled INTO affiliate_enabled
    FROM public.user_products product
    WHERE product.id = NEW.product_id
    FOR UPDATE;
    IF affiliate_enabled IS TRUE THEN
      RAISE EXCEPTION 'Disable product affiliate sales before promoting it on the homepage.';
    END IF;
  END IF;
  IF NEW.status IN ('creating', 'pending') AND EXISTS (
    SELECT 1
    FROM public.product_promotions promotion
    WHERE promotion.product_id = NEW.product_id
      AND promotion.id IS DISTINCT FROM NEW.id
      AND promotion.status IN ('paid', 'sponsored')
      AND promotion.expires_at > pg_catalog.now()
  ) THEN
    RAISE EXCEPTION 'This product already has an active homepage promotion.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_product_promotion_method() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_set_product_featured(
  p_product_id uuid,
  p_featured boolean
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = 'off'
AS $$
DECLARE
  product_seller_id uuid;
  product_is_approved boolean;
  product_stock integer;
  product_price numeric(12,2);
  product_affiliate_enabled boolean;
  seller_is_active boolean;
  active_expires_at timestamptz;
  active_payment_provider text;
  has_pending_promotion boolean;
BEGIN
  IF NOT public.is_boutique_admin() THEN
    RAISE EXCEPTION 'Only administrators can manage featured products.';
  END IF;
  IF p_product_id IS NULL OR p_featured IS NULL THEN
    RAISE EXCEPTION 'A product and featured status are required.';
  END IF;

  IF p_featured IS FALSE THEN
    UPDATE public.product_promotions
    SET status = 'expired', updated_at = pg_catalog.now()
    WHERE product_id = p_product_id
      AND payment_provider = 'admin'
      AND status = 'sponsored'
      AND expires_at > pg_catalog.now();
    RETURN NULL;
  END IF;

  SELECT product.seller_id, product.is_approved, product.stock, product.price,
         product.affiliate_enabled, seller.is_active_seller
  INTO product_seller_id, product_is_approved, product_stock, product_price,
       product_affiliate_enabled, seller_is_active
  FROM public.user_products product
  JOIN public.profiles seller ON seller.id = product.seller_id
  WHERE product.id = p_product_id
  FOR UPDATE OF product;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product was not found.';
  END IF;
  IF product_is_approved IS NOT TRUE OR product_stock < 1 OR seller_is_active IS NOT TRUE THEN
    RAISE EXCEPTION 'Only approved products in stock from active sellers can be featured.';
  END IF;
  IF product_affiliate_enabled IS TRUE THEN
    RAISE EXCEPTION 'Disable product affiliate sales before featuring this product.';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.vendor_subscriptions subscription
    WHERE subscription.user_id = product_seller_id
      AND (
        (subscription.status = 'trial'
          AND pg_catalog.now() <= subscription.trial_ends_at + interval '7 days')
        OR
        (subscription.status = 'active'
          AND subscription.current_period_end IS NOT NULL
          AND pg_catalog.now() <= subscription.current_period_end + interval '7 days')
      )
  ) THEN
    RAISE EXCEPTION 'The seller must have a current subscription to feature this product.';
  END IF;

  SELECT promotion.expires_at, promotion.payment_provider
  INTO active_expires_at, active_payment_provider
  FROM public.product_promotions promotion
  WHERE promotion.product_id = p_product_id
    AND promotion.status IN ('paid', 'sponsored')
    AND promotion.expires_at > pg_catalog.now()
  ORDER BY promotion.expires_at DESC
  LIMIT 1;
  IF active_expires_at IS NOT NULL THEN
    IF active_payment_provider <> 'admin' THEN
      RAISE EXCEPTION 'This product already has an active seller-paid homepage promotion.';
    END IF;
    RETURN active_expires_at;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.product_promotions promotion
    WHERE promotion.product_id = p_product_id
      AND promotion.status IN ('creating', 'pending')
  ) INTO has_pending_promotion;
  IF has_pending_promotion THEN
    RAISE EXCEPTION 'A promotion payment is already in progress for this product.';
  END IF;

  INSERT INTO public.product_promotions(
    product_id, seller_id, order_id, payment_provider, expected_amount,
    original_price, promotional_price, status, paid_at, expires_at
  )
  VALUES (
    p_product_id, product_seller_id, 'ADMIN-PROMO-' || pg_catalog.gen_random_uuid()::text,
    'admin', 0, product_price, product_price,
    'sponsored', NULL, pg_catalog.now() + interval '14 days'
  )
  RETURNING expires_at INTO active_expires_at;

  RETURN active_expires_at;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_set_product_featured(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_product_featured(uuid, boolean) TO authenticated;

DO $$
BEGIN
  IF pg_catalog.to_regprocedure('public.get_marketplace_public_products()') IS NULL
    OR pg_catalog.to_regprocedure('public.get_active_paid_promotional_products()') IS NULL THEN
    RAISE EXCEPTION 'Apply supabase-migration-fix-security-definer-views.sql before this migration.';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_marketplace_public_products()
RETURNS TABLE (
  id uuid,
  seller_id uuid,
  title text,
  description text,
  category text,
  price numeric(12,2),
  old_price numeric(12,2),
  stock integer,
  image_url text,
  is_flash_sale boolean,
  flash_start_at timestamptz,
  is_boosted boolean,
  boost_expires_at timestamptz,
  is_approved boolean,
  created_at timestamptz,
  affiliate_enabled boolean,
  affiliate_commission_rate numeric(7,4),
  has_paid_promotion boolean,
  paid_promotion_expires_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = 'off'
AS $$
SELECT
  product.id, product.seller_id, product.title, product.description, product.category,
  product.price, product.old_price, product.stock, product.image_url,
  product.is_flash_sale, product.flash_start_at, product.is_boosted, product.boost_expires_at,
  product.is_approved, product.created_at, product.affiliate_enabled,
  product.affiliate_commission_rate, promotion.id IS NOT NULL, promotion.expires_at
FROM public.user_products product
JOIN public.profiles seller ON seller.id = product.seller_id
JOIN public.vendor_subscriptions subscription ON subscription.user_id = seller.id
LEFT JOIN LATERAL (
  SELECT active_promotion.id, active_promotion.expires_at
  FROM public.product_promotions active_promotion
  WHERE active_promotion.product_id = product.id
    AND active_promotion.status IN ('paid', 'sponsored')
    AND active_promotion.expires_at > pg_catalog.now()
  ORDER BY active_promotion.expires_at DESC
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
$$;
ALTER FUNCTION public.get_marketplace_public_products() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_marketplace_public_products() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_marketplace_public_products() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_active_paid_promotional_products()
RETURNS TABLE (
  promotion_id uuid,
  product_id uuid,
  seller_id uuid,
  title text,
  category text,
  image_url text,
  stock integer,
  shop_name text,
  original_price numeric(12,2),
  promotional_price numeric(12,2),
  discount_percent integer,
  paid_at timestamptz,
  expires_at timestamptz,
  product_price numeric(12,2)
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = 'off'
AS $$
SELECT DISTINCT ON (promotion.product_id)
  promotion.id, promotion.product_id, promotion.seller_id, product.title, product.category,
  product.image_url, product.stock, seller.shop_name, product.price, product.price,
  0::integer, COALESCE(promotion.paid_at, promotion.created_at), promotion.expires_at, product.price
FROM public.product_promotions promotion
JOIN public.user_products product ON product.id = promotion.product_id
JOIN public.profiles seller ON seller.id = promotion.seller_id
JOIN public.vendor_subscriptions subscription ON subscription.user_id = seller.id
WHERE promotion.status IN ('paid', 'sponsored')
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
ORDER BY promotion.product_id, COALESCE(promotion.paid_at, promotion.created_at) DESC;
$$;
ALTER FUNCTION public.get_active_paid_promotional_products() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_active_paid_promotional_products() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_active_paid_promotional_products() TO anon, authenticated;

DO $$
DECLARE
  view_columns text;
BEGIN
  SELECT pg_catalog.string_agg(
    pg_catalog.format('source.%I::%s AS %I', column_info.attname,
      pg_catalog.format_type(column_info.atttypid, column_info.atttypmod), column_info.attname),
    ', ' ORDER BY column_info.attnum
  )
  INTO view_columns
  FROM pg_catalog.pg_attribute AS column_info
  WHERE column_info.attrelid = pg_catalog.to_regclass('public.marketplace_public_products')
    AND column_info.attnum > 0
    AND NOT column_info.attisdropped;
  EXECUTE pg_catalog.format(
    'CREATE OR REPLACE VIEW public.marketplace_public_products WITH (security_invoker = true) AS SELECT %s FROM public.get_marketplace_public_products() AS source',
    view_columns
  );

  SELECT pg_catalog.string_agg(
    pg_catalog.format('source.%I::%s AS %I', column_info.attname,
      pg_catalog.format_type(column_info.atttypid, column_info.atttypmod), column_info.attname),
    ', ' ORDER BY column_info.attnum
  )
  INTO view_columns
  FROM pg_catalog.pg_attribute AS column_info
  WHERE column_info.attrelid = pg_catalog.to_regclass('public.active_paid_promotional_products')
    AND column_info.attnum > 0
    AND NOT column_info.attisdropped;
  EXECUTE pg_catalog.format(
    'CREATE OR REPLACE VIEW public.active_paid_promotional_products WITH (security_invoker = true) AS SELECT %s FROM public.get_active_paid_promotional_products() AS source',
    view_columns
  );
END;
$$;

GRANT SELECT ON public.marketplace_public_products, public.active_paid_promotional_products TO anon, authenticated;

COMMIT;
