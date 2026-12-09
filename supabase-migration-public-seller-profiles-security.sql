-- Apply after supabase-migration-order-delivery-review.sql.
-- Replace the SECURITY DEFINER view with a public, RLS-protected profile projection.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS relation
    JOIN pg_catalog.pg_namespace AS n
      ON n.oid = relation.relnamespace
    WHERE n.nspname = 'public'
      AND relation.relname = 'public_seller_profiles'
      AND relation.relkind = 'v'
  ) THEN
    DROP VIEW public.public_seller_profiles;
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS public.public_seller_profiles (
  id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  shop_name text,
  is_active_seller boolean NOT NULL DEFAULT true CHECK (is_active_seller IS TRUE),
  whatsapp text,
  whatsapp_number text,
  seller_zone text,
  address text,
  avatar_url text,
  facebook_url text
);

ALTER TABLE public.public_seller_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can view active seller profiles"
  ON public.public_seller_profiles;
CREATE POLICY "Public can view active seller profiles"
  ON public.public_seller_profiles
  FOR SELECT TO anon, authenticated
  USING (is_active_seller IS TRUE);

REVOKE ALL ON TABLE public.public_seller_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.public_seller_profiles TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.sync_public_seller_profile()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.is_active_seller IS TRUE THEN
    INSERT INTO public.public_seller_profiles (
      id, shop_name, is_active_seller, whatsapp, whatsapp_number,
      seller_zone, address, avatar_url, facebook_url
    )
    VALUES (
      NEW.id, NEW.shop_name, NEW.is_active_seller, NEW.whatsapp,
      NEW.whatsapp_number, NEW.seller_zone, NEW.address, NEW.avatar_url, NEW.facebook_url
    )
    ON CONFLICT (id) DO UPDATE SET
      shop_name = EXCLUDED.shop_name,
      is_active_seller = EXCLUDED.is_active_seller,
      whatsapp = EXCLUDED.whatsapp,
      whatsapp_number = EXCLUDED.whatsapp_number,
      seller_zone = EXCLUDED.seller_zone,
      address = EXCLUDED.address,
      avatar_url = EXCLUDED.avatar_url,
      facebook_url = EXCLUDED.facebook_url;
  ELSE
    DELETE FROM public.public_seller_profiles WHERE id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.sync_public_seller_profile() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.sync_public_seller_profile() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sync_public_seller_profile ON public.profiles;
CREATE TRIGGER sync_public_seller_profile
AFTER INSERT OR UPDATE ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.sync_public_seller_profile();

INSERT INTO public.public_seller_profiles (
  id, shop_name, is_active_seller, whatsapp, whatsapp_number,
  seller_zone, address, avatar_url, facebook_url
)
SELECT
  id, shop_name, is_active_seller, whatsapp, whatsapp_number,
  seller_zone, address, avatar_url, facebook_url
FROM public.profiles
WHERE is_active_seller IS TRUE
ON CONFLICT (id) DO UPDATE SET
  shop_name = EXCLUDED.shop_name,
  is_active_seller = EXCLUDED.is_active_seller,
  whatsapp = EXCLUDED.whatsapp,
  whatsapp_number = EXCLUDED.whatsapp_number,
  seller_zone = EXCLUDED.seller_zone,
  address = EXCLUDED.address,
  avatar_url = EXCLUDED.avatar_url,
  facebook_url = EXCLUDED.facebook_url;
