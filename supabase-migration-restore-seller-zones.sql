-- Restore seller zones from the signup/application data and keep public profiles synchronized.
BEGIN;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS seller_zone text;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS address text;

ALTER TABLE public.vendor_applications
  ADD COLUMN IF NOT EXISTS seller_zone text;

ALTER TABLE public.public_seller_profiles
  ADD COLUMN IF NOT EXISTS seller_zone text;

ALTER TABLE public.public_seller_profiles
  ADD COLUMN IF NOT EXISTS address text;

UPDATE public.vendor_applications AS application
SET seller_zone = COALESCE(
  NULLIF(BTRIM(application.seller_zone), ''),
  NULLIF(BTRIM(application.address), '')
),
address = COALESCE(
  NULLIF(BTRIM(application.address), ''),
  NULLIF(BTRIM(application.seller_zone), '')
);

UPDATE public.profiles AS profile
SET seller_zone = COALESCE(
  NULLIF(BTRIM(profile.seller_zone), ''),
  NULLIF(BTRIM(application.seller_zone), ''),
  NULLIF(BTRIM(application.address), ''),
  NULLIF(BTRIM(profile.address), ''),
  NULLIF(BTRIM(auth_user.raw_user_meta_data ->> 'seller_zone'), ''),
  NULLIF(BTRIM(auth_user.raw_user_meta_data ->> 'address'), '')
),
address = COALESCE(
  NULLIF(BTRIM(profile.address), ''),
  NULLIF(BTRIM(application.address), ''),
  NULLIF(BTRIM(application.seller_zone), ''),
  NULLIF(BTRIM(profile.seller_zone), ''),
  NULLIF(BTRIM(auth_user.raw_user_meta_data ->> 'address'), ''),
  NULLIF(BTRIM(auth_user.raw_user_meta_data ->> 'seller_zone'), '')
)
FROM auth.users AS auth_user
LEFT JOIN public.vendor_applications AS application
  ON application.user_id = auth_user.id
WHERE profile.id = auth_user.id;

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
      NEW.whatsapp_number,
      COALESCE(NULLIF(BTRIM(NEW.seller_zone), ''), NULLIF(BTRIM(NEW.address), '')),
      COALESCE(NULLIF(BTRIM(NEW.address), ''), NULLIF(BTRIM(NEW.seller_zone), '')),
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
  COALESCE(NULLIF(BTRIM(seller_zone), ''), NULLIF(BTRIM(address), '')),
  COALESCE(NULLIF(BTRIM(address), ''), NULLIF(BTRIM(seller_zone), '')),
  avatar_url, facebook_url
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

CREATE OR REPLACE FUNCTION public.handle_boutique_signup()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  requested_role text := NEW.raw_user_meta_data ->> 'role';
  applicant_name text := NULLIF(BTRIM(NEW.raw_user_meta_data ->> 'full_name'), '');
  seller_zone text := COALESCE(
    NULLIF(BTRIM(NEW.raw_user_meta_data ->> 'seller_zone'), ''),
    NULLIF(BTRIM(NEW.raw_user_meta_data ->> 'address'), '')
  );
BEGIN
  IF requested_role IS NULL OR requested_role NOT IN ('seller', 'affiliate') THEN
    RAISE EXCEPTION 'Choose vendor or affiliate registration.';
  END IF;

  INSERT INTO public.profiles (
    id, email, full_name, role, is_active_seller, shop_name,
    whatsapp_number, address, seller_zone
  ) VALUES (
    NEW.id,
    NEW.email,
    COALESCE(applicant_name, NEW.email),
    CASE WHEN requested_role = 'seller' THEN 'pending_seller' ELSE 'affiliate' END,
    false,
    CASE WHEN requested_role = 'seller' THEN NULLIF(BTRIM(NEW.raw_user_meta_data ->> 'shop_name'), '') ELSE NULL END,
    CASE WHEN requested_role = 'seller' THEN NULLIF(BTRIM(NEW.raw_user_meta_data ->> 'whatsapp_number'), '') ELSE NULL END,
    CASE WHEN requested_role = 'seller' THEN seller_zone ELSE NULL END,
    CASE WHEN requested_role = 'seller' THEN seller_zone ELSE NULL END
  )
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    full_name = EXCLUDED.full_name,
    role = EXCLUDED.role,
    is_active_seller = false,
    shop_name = EXCLUDED.shop_name,
    whatsapp_number = EXCLUDED.whatsapp_number,
    address = EXCLUDED.address,
    seller_zone = EXCLUDED.seller_zone;

  IF requested_role = 'seller' THEN
    DELETE FROM public.affiliates WHERE user_id = NEW.id;

    INSERT INTO public.vendor_applications (
      user_id, email, full_name, shop_name, whatsapp_number, address, seller_zone,
      product_categories, product_description
    ) VALUES (
      NEW.id,
      NEW.email,
      COALESCE(applicant_name, NEW.email),
      NULLIF(BTRIM(NEW.raw_user_meta_data ->> 'shop_name'), ''),
      NULLIF(BTRIM(NEW.raw_user_meta_data ->> 'whatsapp_number'), ''),
      seller_zone,
      seller_zone,
      NULLIF(BTRIM(NEW.raw_user_meta_data ->> 'product_categories'), ''),
      NULLIF(BTRIM(NEW.raw_user_meta_data ->> 'product_description'), '')
    )
    ON CONFLICT (user_id) DO UPDATE SET
      email = EXCLUDED.email,
      full_name = EXCLUDED.full_name,
      shop_name = EXCLUDED.shop_name,
      whatsapp_number = EXCLUDED.whatsapp_number,
      address = EXCLUDED.address,
      seller_zone = EXCLUDED.seller_zone,
      product_categories = EXCLUDED.product_categories,
      product_description = EXCLUDED.product_description,
      status = 'pending',
      admin_message = NULL,
      reviewed_at = NULL,
      reviewed_by = NULL;

    UPDATE auth.users
    SET banned_until = now() + interval '100 years'
    WHERE id = NEW.id;
  ELSE
    DELETE FROM public.vendor_applications WHERE user_id = NEW.id;

    IF NOT EXISTS (SELECT 1 FROM public.affiliates WHERE user_id = NEW.id) THEN
      INSERT INTO public.affiliates (user_id, referral_code, balance, total_referrals)
      VALUES (
        NEW.id,
        'AFF-' || UPPER(SUBSTRING(REPLACE(NEW.id::text, '-', ''), 1, 12)),
        0,
        0
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_boutique_signup() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_created_boutique_piyay ON auth.users;
DROP TRIGGER IF EXISTS zzzzzzzzzzzzzz_boutique_signup_role_guard ON auth.users;
CREATE TRIGGER zzzzzzzzzzzzzz_boutique_signup_role_guard
AFTER INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION public.handle_boutique_signup();

COMMIT;
