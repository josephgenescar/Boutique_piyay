-- Notification flow hardening for Boutique Piyay.
-- Keeps existing in-app and push notifications while preventing registration
-- emails from being queued twice (notify-registration already sends them via Brevo).

CREATE OR REPLACE FUNCTION public.create_boutique_notification(
  p_user_id uuid,
  p_seller_id uuid,
  p_recipient_role text,
  p_type text,
  p_title text,
  p_message text,
  p_action_url text DEFAULT NULL,
  p_order_id uuid DEFAULT NULL,
  p_product_id uuid DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb,
  p_event_key text DEFAULT NULL,
  p_email_delivery boolean DEFAULT true
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE result_id uuid;
BEGIN
  INSERT INTO public.notifications (
    user_id, seller_id, recipient_role, type, title, message, body,
    action_url, order_id, product_id, metadata, event_key
  )
  VALUES (
    p_user_id, p_seller_id, p_recipient_role, p_type, p_title, p_message, p_message,
    p_action_url, p_order_id, p_product_id, p_metadata, p_event_key
  )
  ON CONFLICT DO NOTHING
  RETURNING id INTO result_id;

  IF result_id IS NOT NULL THEN
    INSERT INTO public.notification_delivery_logs(notification_id,event_key,channel,status)
    VALUES
      (result_id,p_event_key,'in_app','sent'),
      (result_id,p_event_key,'push','pending')
    ON CONFLICT DO NOTHING;

    IF p_email_delivery THEN
      INSERT INTO public.notification_delivery_logs(notification_id,event_key,channel,status)
      VALUES (result_id,p_event_key,'email','pending')
      ON CONFLICT DO NOTHING;
    END IF;
  END IF;
  RETURN result_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_boutique_notification(uuid,uuid,text,text,text,text,text,uuid,uuid,jsonb,text,boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_boutique_notification(uuid,uuid,text,text,text,text,text,uuid,uuid,jsonb,text,boolean)
  TO service_role;

DROP FUNCTION IF EXISTS public.create_boutique_notification(
  uuid,uuid,text,text,text,text,text,uuid,uuid,jsonb,text
);

CREATE OR REPLACE FUNCTION public.handle_profile_notification_events()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE admin record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.create_boutique_notification(
      NEW.id, NULL,
      CASE
        WHEN NEW.role IN ('seller','pending_seller') THEN 'vendor'
        WHEN NEW.role = 'affiliate' THEN 'affiliate'
        ELSE 'customer'
      END,
      'registration_confirmed',
      'Kont ou kreye',
      'Byenveni sou Boutique Piyay. Kont ou an pare pou itilize.',
      CASE WHEN NEW.role = 'affiliate' THEN '/affiliate-dashboard.html'
           WHEN NEW.role IN ('seller','pending_seller') THEN '/vendor-application-status.html'
           ELSE '/account.html' END,
      NULL, NULL,
      jsonb_build_object('role',NEW.role),
      'profile:registered:' || NEW.id::text,
      false
    );

    FOR admin IN SELECT id FROM public.profiles WHERE role = 'admin'
    LOOP
      PERFORM public.create_boutique_notification(
        admin.id, NULL, 'admin',
        CASE
          WHEN NEW.role IN ('seller','pending_seller') THEN 'new_vendor_registration'
          WHEN NEW.role = 'affiliate' THEN 'new_affiliate_registration'
          ELSE 'new_customer_registration'
        END,
        CASE
          WHEN NEW.role IN ('seller','pending_seller') THEN 'Nouvo vandè enskri'
          WHEN NEW.role = 'affiliate' THEN 'Nouvo afilye enskri'
          ELSE 'Nouvo kliyan enskri'
        END,
        COALESCE(NEW.full_name,NEW.shop_name,NEW.email,'Nouvo itilizatè'),
        '/admin-stats.html', NULL, NULL,
        jsonb_build_object('user_id',NEW.id,'role',NEW.role),
        'profile:admin:' || NEW.id::text,
        false
      );
    END LOOP;
  ELSIF TG_OP = 'UPDATE'
    AND NEW.is_active_seller IS DISTINCT FROM OLD.is_active_seller
    AND NEW.is_active_seller = true THEN
    PERFORM public.create_boutique_notification(
      NEW.id, NEW.id, 'vendor', 'vendor_approved',
      'Boutik ou apwouve',
      'Administratè a apwouve kont vandè ou. Ou ka ajoute ak jere pwodwi yo kounye a.',
      '/dashboard.html', NULL, NULL,
      jsonb_build_object('is_active_seller',true),
      'vendor:approved:' || NEW.id::text,
      true
    );
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trigger_boutique_profile_notifications ON public.profiles;
CREATE TRIGGER trigger_boutique_profile_notifications
AFTER INSERT OR UPDATE OF is_active_seller ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.handle_profile_notification_events();
