BEGIN;

CREATE OR REPLACE FUNCTION public.handle_order_notification_events()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  admin record;
  event_key text;
  order_message text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    event_key := 'order:new:' || NEW.id::text;
    order_message := 'Kòmand #' || COALESCE(NEW.order_group_id, NEW.id::text) ||
      ' — ' || COALESCE(NEW.product_title, 'Pwodwi') || ' (' ||
      COALESCE(NEW.quantity::text, '1') || ')';
    IF NEW.seller_id IS NOT NULL THEN
      PERFORM public.create_boutique_notification(
        NEW.seller_id, NEW.seller_id, 'vendor', 'new_order',
        'Nouvo kòmand sou boutik ou', order_message, '/dashboard.html',
        NEW.id, NEW.product_id,
        jsonb_build_object('order_group_id',NEW.order_group_id,'amount',NEW.amount),
        event_key || ':' || NEW.seller_id::text
      );
    END IF;
    IF NEW.buyer_id IS NOT NULL THEN
      PERFORM public.create_boutique_notification(
        NEW.buyer_id, NULL, 'customer', 'order_confirmed',
        'Kòmand ou an fèt', order_message, '/dashboard.html',
        NEW.id, NEW.product_id,
        jsonb_build_object('order_group_id',NEW.order_group_id,'amount',NEW.amount),
        event_key || ':' || NEW.buyer_id::text
      );
    END IF;
    FOR admin IN
      SELECT id FROM public.profiles WHERE role = 'admin'
    LOOP
      PERFORM public.create_boutique_notification(
        admin.id, NULL, 'admin', 'new_order',
        'Nouvo kòmand sou Boutique Piyay', order_message,
        '/admin-stats.html', NEW.id, NEW.product_id,
        jsonb_build_object('order_group_id',NEW.order_group_id,'amount',NEW.amount),
        event_key || ':' || admin.id::text
      );
    END LOOP;
  ELSIF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    event_key := 'order:status:' || NEW.id::text || ':' || NEW.status;
    order_message := 'Kòmand #' || COALESCE(NEW.order_group_id, NEW.id::text) ||
      ' chanje nan estati: ' || NEW.status;
    IF NEW.seller_id IS NOT NULL THEN
      PERFORM public.create_boutique_notification(
        NEW.seller_id, NEW.seller_id, 'vendor', 'order_status',
        'Estati kòmand chanje', order_message, '/dashboard.html',
        NEW.id, NEW.product_id,
        jsonb_build_object('status',NEW.status,'order_group_id',NEW.order_group_id),
        event_key || ':' || NEW.seller_id::text
      );
    END IF;
    IF NEW.buyer_id IS NOT NULL THEN
      PERFORM public.create_boutique_notification(
        NEW.buyer_id, NULL, 'customer', 'order_status',
        'Mizajou sou kòmand ou', order_message, '/dashboard.html',
        NEW.id, NEW.product_id,
        jsonb_build_object('status',NEW.status,'order_group_id',NEW.order_group_id),
        event_key || ':' || NEW.buyer_id::text
      );
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

COMMIT;
