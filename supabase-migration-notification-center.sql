BEGIN;

CREATE TABLE IF NOT EXISTS public.admin_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type text NOT NULL,
  title text NOT NULL,
  message text,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_read boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  event_key text
);
ALTER TABLE public.admin_notifications ADD COLUMN IF NOT EXISTS event_key text;
CREATE UNIQUE INDEX IF NOT EXISTS admin_notifications_event_key_unique
  ON public.admin_notifications(event_key) WHERE event_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  seller_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  recipient_role text,
  order_id uuid,
  product_id uuid,
  type text NOT NULL,
  title text NOT NULL,
  message text,
  body text,
  action_url text,
  is_read boolean NOT NULL DEFAULT false,
  read boolean NOT NULL DEFAULT false,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  event_key text
);

ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS user_id uuid;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS seller_id uuid;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS recipient_role text;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS order_id uuid;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS product_id uuid;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS type text;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS title text;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS message text;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS body text;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS action_url text;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS is_read boolean NOT NULL DEFAULT false;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS read boolean NOT NULL DEFAULT false;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS read_at timestamptz;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS data jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS event_key text;

CREATE UNIQUE INDEX IF NOT EXISTS notifications_event_key_unique
  ON public.notifications(event_key) WHERE event_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON public.notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_seller_created
  ON public.notifications(seller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_unread
  ON public.notifications(user_id, is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS public.notification_preferences (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email_enabled boolean NOT NULL DEFAULT true,
  push_enabled boolean NOT NULL DEFAULT true,
  sound_enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  platform text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.push_subscriptions ADD COLUMN IF NOT EXISTS platform text;
CREATE UNIQUE INDEX IF NOT EXISTS push_subscriptions_endpoint_unique
  ON public.push_subscriptions(endpoint);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_usera
  ON public.push_subscriptions(user_id);

CREATE TABLE IF NOT EXISTS public.notification_delivery_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid REFERENCES public.notifications(id) ON DELETE CASCADE,
  event_key text,
  channel text NOT NULL CHECK (channel IN ('email','push','in_app')),
  status text NOT NULL DEFAULT 'pending',
  provider_message_id text,
  error_message text,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS notification_delivery_event_channel_unique
  ON public.notification_delivery_logs(event_key, channel)
  WHERE event_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notification_delivery_status
  ON public.notification_delivery_logs(status, next_attempt_at);

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_delivery_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own notifications" ON public.notifications;
CREATE POLICY "Users read own notifications"
  ON public.notifications FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR (seller_id = auth.uid())
    OR public.is_boutique_admin()
  );

DROP POLICY IF EXISTS "Users update own notifications" ON public.notifications;
CREATE POLICY "Users update own notifications"
  ON public.notifications FOR UPDATE TO authenticated
  USING (
    user_id = auth.uid()
    OR seller_id = auth.uid()
  )
  WITH CHECK (
    user_id = auth.uid()
    OR seller_id = auth.uid()
  );

DROP POLICY IF EXISTS "Users manage own notification preferences" ON public.notification_preferences;
CREATE POLICY "Users manage own notification preferences"
  ON public.notification_preferences FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "Users manage own push subscriptions" ON public.push_subscriptions;
CREATE POLICY "Users manage own push subscriptions"
  ON public.push_subscriptions FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "Admin views notification delivery logs" ON public.notification_delivery_logs;
CREATE POLICY "Admin views notification delivery logs"
  ON public.notification_delivery_logs FOR SELECT TO authenticated
  USING (public.is_boutique_admin());

CREATE OR REPLACE FUNCTION public.mark_notification_read(p_notification_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE updated_count integer;
BEGIN
  UPDATE public.notifications
  SET is_read = true, read = true, read_at = now()
  WHERE id = p_notification_id
    AND (user_id = auth.uid() OR seller_id = auth.uid());
  GET DIAGNOSTICS updated_count = ROW_COUNT;
  RETURN updated_count > 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_all_notifications_read()
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE updated_count integer;
BEGIN
  UPDATE public.notifications
  SET is_read = true, read = true, read_at = now()
  WHERE (user_id = auth.uid() OR seller_id = auth.uid())
    AND is_read = false;
  GET DIAGNOSTICS updated_count = ROW_COUNT;
  RETURN updated_count;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_notification_read(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.mark_all_notifications_read() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_notification_read(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mark_all_notifications_read() TO authenticated;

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
  p_event_key text DEFAULT NULL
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
      (result_id,p_event_key,'push','pending'),
      (result_id,p_event_key,'email','pending')
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN result_id;
END;
$$;
REVOKE ALL ON FUNCTION public.create_boutique_notification(uuid,uuid,text,text,text,text,text,uuid,uuid,jsonb,text) FROM PUBLIC, anon;

-- Order events: create role-specific in-app notifications.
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
        jsonb_build_object('order_group_id',NEW.order_group_id,'amount',NEW.amount,'customer_email',NEW.customer_email),
        event_key || ':' || NEW.seller_id::text
      );
    END IF;
    IF NEW.buyer_id IS NOT NULL THEN
      PERFORM public.create_boutique_notification(
        NEW.buyer_id, NULL, 'customer', 'order_confirmed',
        'Kòmand ou an fèt', order_message, '/dashboard.html',
        NEW.id, NEW.product_id,
        jsonb_build_object('order_group_id',NEW.order_group_id,'amount',NEW.amount,'customer_email',NEW.customer_email),
        event_key || ':' || NEW.buyer_id::text
      );
    ELSIF length(trim(COALESCE(NEW.customer_email,''))) > 0 THEN
      PERFORM public.create_boutique_notification(
        NULL, NULL, 'customer', 'order_confirmed',
        'Kòmand ou an fèt', order_message, '/dashboard.html',
        NEW.id, NEW.product_id,
        jsonb_build_object('order_group_id',NEW.order_group_id,'amount',NEW.amount,'customer_email',NEW.customer_email),
        event_key || ':guest'
      );
    END IF;
    FOR admin IN SELECT id FROM public.profiles WHERE role = 'admin'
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
        jsonb_build_object('status',NEW.status,'order_group_id',NEW.order_group_id,'customer_email',NEW.customer_email),
        event_key || ':' || NEW.seller_id::text
      );
    END IF;
    IF NEW.buyer_id IS NOT NULL THEN
      PERFORM public.create_boutique_notification(
        NEW.buyer_id, NULL, 'customer', 'order_status',
        'Mizajou sou kòmand ou', order_message, '/dashboard.html',
        NEW.id, NEW.product_id,
        jsonb_build_object('status',NEW.status,'order_group_id',NEW.order_group_id,'customer_email',NEW.customer_email),
        event_key || ':' || NEW.buyer_id::text
      );
    ELSIF length(trim(COALESCE(NEW.customer_email,''))) > 0 THEN
      PERFORM public.create_boutique_notification(
        NULL, NULL, 'customer', 'order_status',
        'Mizajou sou kòmand ou', order_message, '/dashboard.html',
        NEW.id, NEW.product_id,
        jsonb_build_object('status',NEW.status,'order_group_id',NEW.order_group_id,'customer_email',NEW.customer_email),
        event_key || ':guest'
      );
    END IF;
    FOR admin IN SELECT id FROM public.profiles WHERE role = 'admin'
    LOOP
      PERFORM public.create_boutique_notification(
        admin.id, NULL, 'admin', 'order_status',
        'Mizajou sou yon kòmand', order_message,
        '/admin-stats.html', NEW.id, NEW.product_id,
        jsonb_build_object('status',NEW.status,'order_group_id',NEW.order_group_id),
        event_key || ':admin:' || admin.id::text
      );
    END LOOP;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
DROP TRIGGER IF EXISTS trigger_boutique_order_notifications ON public.orders;
CREATE TRIGGER trigger_boutique_order_notifications
AFTER INSERT OR UPDATE OF status ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.handle_order_notification_events();

-- Product submission and approval/rejection events.
CREATE OR REPLACE FUNCTION public.handle_product_notification_events()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE admin record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.create_boutique_notification(
      NEW.seller_id, NEW.seller_id, 'vendor', 'product_submitted',
      'Pwodwi soumèt pou apwobasyon',
      'Pwodwi "' || COALESCE(NEW.title,'Pwodwi') || '" ap tann apwobasyon.',
      '/dashboard.html', NULL, NEW.id,
      jsonb_build_object('is_approved',NEW.is_approved),
      'product:submitted:' || NEW.id::text
    );
    FOR admin IN SELECT id FROM public.profiles WHERE role = 'admin'
    LOOP
      PERFORM public.create_boutique_notification(
        admin.id, NULL, 'admin', 'product_approval_request',
        'Pwodwi bezwen apwobasyon',
        'Pwodwi "' || COALESCE(NEW.title,'Pwodwi') || '" bezwen apwobasyon.',
        '/admin-stats.html', NULL, NEW.id,
        jsonb_build_object('seller_id',NEW.seller_id),
        'product:admin-submitted:' || NEW.id::text
      );
    END LOOP;
  ELSIF TG_OP = 'UPDATE' AND NEW.is_approved IS DISTINCT FROM OLD.is_approved THEN
    IF NEW.is_approved THEN
      PERFORM public.create_boutique_notification(
        NEW.seller_id, NEW.seller_id, 'vendor', 'product_approved',
        'Pwodwi apwouve',
        'Pwodwi "' || COALESCE(NEW.title,'Pwodwi') || '" apwouve epi li disponib.',
        '/dashboard.html', NULL, NEW.id,
        jsonb_build_object('is_approved',true),
        'product:approved:' || NEW.id::text
      );
    ELSE
      PERFORM public.create_boutique_notification(
        NEW.seller_id, NEW.seller_id, 'vendor', 'product_rejected',
        'Pwodwi rejte',
        'Pwodwi "' || COALESCE(NEW.title,'Pwodwi') || '" pa t apwouve.',
        '/dashboard.html', NULL, NEW.id,
        jsonb_build_object('is_approved',false),
        'product:rejected:' || NEW.id::text
      );
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
DROP TRIGGER IF EXISTS trigger_boutique_product_notifications ON public.user_products;
CREATE TRIGGER trigger_boutique_product_notifications
AFTER INSERT OR UPDATE OF is_approved ON public.user_products
FOR EACH ROW EXECUTE FUNCTION public.handle_product_notification_events();

-- Registration and account activation events.
CREATE OR REPLACE FUNCTION public.handle_profile_notification_events()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE admin record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.create_boutique_notification(
      NEW.id, NULL,
      CASE WHEN NEW.role = 'seller' THEN 'vendor' ELSE 'customer' END,
      'registration_confirmed',
      'Kont ou kreye',
      'Byenveni sou Boutique Piyay. Kont ou an pare pou itilize.',
      '/dashboard.html', NULL, NULL,
      jsonb_build_object('role',NEW.role),
      'profile:registered:' || NEW.id::text
    );
    FOR admin IN SELECT id FROM public.profiles WHERE role = 'admin'
    LOOP
      PERFORM public.create_boutique_notification(
        admin.id, NULL, 'admin',
        CASE WHEN NEW.role IN ('seller','pending_seller') THEN 'new_vendor_registration' ELSE 'new_customer_registration' END,
        CASE WHEN NEW.role IN ('seller','pending_seller') THEN 'Nouvo vandè enskri' ELSE 'Nouvo kliyan enskri' END,
        COALESCE(NEW.full_name,NEW.shop_name,NEW.email,'Nouvo itilizatè'),
        '/admin-stats.html', NULL, NULL,
        jsonb_build_object('user_id',NEW.id,'role',NEW.role),
        'profile:admin:' || NEW.id::text
      );
    END LOOP;
  ELSIF TG_OP = 'UPDATE' AND NEW.is_active_seller IS DISTINCT FROM OLD.is_active_seller
    AND NEW.is_active_seller = true THEN
    PERFORM public.create_boutique_notification(
      NEW.id, NEW.id, 'vendor', 'vendor_approved',
      'Boutik ou apwouve',
      'Administratè a apwouve kont vandè ou. Ou ka ajoute ak jere pwodwi yo kounye a.',
      '/dashboard.html', NULL, NULL,
      jsonb_build_object('is_active_seller',true),
      'vendor:approved:' || NEW.id::text
    );
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
DROP TRIGGER IF EXISTS trigger_boutique_profile_notifications ON public.profiles;
CREATE TRIGGER trigger_boutique_profile_notifications
AFTER INSERT OR UPDATE OF is_active_seller ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.handle_profile_notification_events();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'notifications'
  ) THEN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
    ELSE
      RAISE NOTICE 'supabase_realtime publication is missing; notification badge updates will require a page refresh.';
    END IF;
  END IF;
END;
$$;

COMMIT;
