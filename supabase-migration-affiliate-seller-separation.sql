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
SET is_active_seller = true
WHERE role = 'admin'
  AND NULLIF(BTRIM(shop_name), '') IS NOT NULL
  AND is_active_seller IS DISTINCT FROM true;

UPDATE public.profiles
SET is_active_seller = false
WHERE role IS DISTINCT FROM 'seller'
  AND role IS DISTINCT FROM 'admin'
  AND is_active_seller IS TRUE;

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
    WHERE id = p_supplier_id
      AND role IN ('seller', 'admin')
      AND is_active_seller IS TRUE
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

COMMIT;
