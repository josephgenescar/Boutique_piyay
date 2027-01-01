BEGIN;

CREATE OR REPLACE FUNCTION public.prevent_vendor_self_approval()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.role = 'affiliate'
    AND NULLIF(BTRIM(NEW.shop_name), '') IS NOT NULL THEN
    RAISE EXCEPTION 'Affiliate accounts cannot have a shop.';
  END IF;
  IF NEW.is_active_seller IS TRUE
    AND NEW.role IS DISTINCT FROM 'seller'
    AND NEW.role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Only seller or admin accounts can have an active shop.';
  END IF;
  IF NEW.is_active_seller IS TRUE AND NEW.role = 'admin'
    AND NULLIF(BTRIM(NEW.shop_name), '') IS NULL THEN
    RAISE EXCEPTION 'An active admin shop must have a shop name.';
  END IF;
  IF TG_OP = 'UPDATE' AND auth.uid() = OLD.id
    AND (NEW.role IS DISTINCT FROM OLD.role OR NEW.is_active_seller IS DISTINCT FROM OLD.is_active_seller)
    AND NOT public.is_boutique_admin() THEN
    RAISE EXCEPTION 'Vendor access must be approved by an administrator.';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_vendor_self_approval() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS prevent_vendor_self_approval ON public.profiles;
CREATE TRIGGER prevent_vendor_self_approval
  BEFORE INSERT OR UPDATE OF role, is_active_seller, shop_name ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_vendor_self_approval();

UPDATE public.profiles
SET shop_name = NULL,
    is_active_seller = false
WHERE role = 'affiliate'
  AND (
    NULLIF(BTRIM(shop_name), '') IS NOT NULL
    OR is_active_seller IS TRUE
  );

COMMIT;
