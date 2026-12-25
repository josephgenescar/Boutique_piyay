-- Run once after notification migrations if PostgreSQL reports
-- create_boutique_notification is not unique.
BEGIN;

DROP FUNCTION IF EXISTS public.create_boutique_notification(
  uuid, uuid, text, text, text, text, text, uuid, uuid, jsonb, text
);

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

REVOKE ALL ON FUNCTION public.create_boutique_notification(
  uuid, uuid, text, text, text, text, text, uuid, uuid, jsonb, text, boolean
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_boutique_notification(
  uuid, uuid, text, text, text, text, text, uuid, uuid, jsonb, text, boolean
) TO service_role;

COMMIT;
