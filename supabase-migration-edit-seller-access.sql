-- Repair approved seller access and product editing policies.
BEGIN;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS role text,
  ADD COLUMN IF NOT EXISTS is_active_seller boolean DEFAULT false;

-- Keep approved vendor applications consistent with active seller profiles.
UPDATE public.profiles AS profile
SET role = 'seller',
    is_active_seller = true
FROM public.vendor_applications AS application
WHERE application.user_id = profile.id
  AND application.status = 'approved'
  AND profile.role IS DISTINCT FROM 'admin';

-- Keep active sellers consistent even if the application row has not been duplicated.
UPDATE public.profiles AS profile
SET role = 'seller'
WHERE profile.is_active_seller = true
  AND profile.role IS DISTINCT FROM 'admin'
  AND profile.role IS DISTINCT FROM 'seller';

CREATE OR REPLACE FUNCTION public.is_boutique_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = 'off'
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND role = 'admin'
  );
$$;

REVOKE ALL ON FUNCTION public.is_boutique_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_boutique_admin() TO authenticated;

-- Product ownership policy. Sellers may view and edit only their own products.
DROP POLICY IF EXISTS "Sellers can view own products" ON public.user_products;
CREATE POLICY "Sellers can view own products"
  ON public.user_products
  FOR SELECT
  TO authenticated
  USING (seller_id = auth.uid());

DROP POLICY IF EXISTS "Sellers can update own products" ON public.user_products;
CREATE POLICY "Sellers can update own products"
  ON public.user_products
  FOR UPDATE
  TO authenticated
  USING (seller_id = auth.uid())
  WITH CHECK (seller_id = auth.uid());

-- Authenticated sellers may create products only for themselves.
DROP POLICY IF EXISTS "Moun loge ka ajoute pwodwi" ON public.user_products;
CREATE POLICY "Moun loge ka ajoute pwodwi"
  ON public.user_products
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_boutique_admin()
    OR (
      seller_id = auth.uid()
      AND EXISTS (
        SELECT 1
        FROM public.profiles
        WHERE id = auth.uid()
          AND role = 'seller'
          AND is_active_seller = true
      )
    )
  );

-- Permit an authenticated user to read its own profile.
DROP POLICY IF EXISTS "Users can view own profile" ON public.profiles;
CREATE POLICY "Users can view own profile"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (id = auth.uid());

COMMIT;
