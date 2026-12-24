-- Apply after supabase-migration-paid-promotions-subscriptions.sql.
-- These functions expose only the same public catalog fields as the original views.

BEGIN;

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
  product.id,
  product.seller_id,
  product.title,
  product.description,
  product.category,
  product.price,
  product.old_price,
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
  promotion.id IS NOT NULL,
  promotion.expires_at
FROM public.user_products product
JOIN public.profiles seller ON seller.id = product.seller_id
JOIN public.vendor_subscriptions subscription ON subscription.user_id = seller.id
LEFT JOIN LATERAL (
  SELECT active_promotion.id, active_promotion.expires_at
  FROM public.product_promotions active_promotion
  WHERE active_promotion.product_id = product.id
    AND active_promotion.status IN ('paid', 'sponsored')
    AND active_promotion.expires_at > pg_catalog.now()
  ORDER BY COALESCE(active_promotion.paid_at, active_promotion.created_at) DESC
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

DO $$
DECLARE
  view_columns text;
BEGIN
  IF pg_catalog.to_regclass('public.marketplace_public_products') IS NULL THEN
    RAISE EXCEPTION 'public.marketplace_public_products must exist before applying this migration';
  END IF;

  SELECT pg_catalog.string_agg(
    pg_catalog.format(
      'source.%I::%s AS %I',
      column_info.attname,
      pg_catalog.format_type(column_info.atttypid, column_info.atttypmod),
      column_info.attname
    ),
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
END;
$$;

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
  promotion.id,
  promotion.product_id,
  promotion.seller_id,
  product.title,
  product.category,
  product.image_url,
  product.stock,
  seller.shop_name,
  product.price,
  product.price,
  0::integer,
  COALESCE(promotion.paid_at, promotion.created_at),
  promotion.expires_at,
  product.price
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
  IF pg_catalog.to_regclass('public.active_paid_promotional_products') IS NULL THEN
    RAISE EXCEPTION 'public.active_paid_promotional_products must exist before applying this migration';
  END IF;

  SELECT pg_catalog.string_agg(
    pg_catalog.format(
      'source.%I::%s AS %I',
      column_info.attname,
      pg_catalog.format_type(column_info.atttypid, column_info.atttypmod),
      column_info.attname
    ),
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

GRANT SELECT ON public.marketplace_public_products, public.active_paid_promotional_products
  TO anon, authenticated;

COMMIT;
