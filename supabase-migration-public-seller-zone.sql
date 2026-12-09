-- Run once after supabase-migration-public-seller-profiles-security.sql.
-- Add public seller zones to the safe public profile projection.
BEGIN;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS seller_zone text;

ALTER TABLE public.public_seller_profiles
  ADD COLUMN IF NOT EXISTS seller_zone text;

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
      NEW.whatsapp_number, NEW.seller_zone, NEW.address,
      NEW.avatar_url, NEW.facebook_url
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

COMMIT;
