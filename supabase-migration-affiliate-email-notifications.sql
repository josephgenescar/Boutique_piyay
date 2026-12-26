-- Queue email delivery for affiliate commission and payout notifications.
-- Run after the notification center and notification flow hardening migrations.

CREATE OR REPLACE FUNCTION public.handle_affiliate_whatsapp_ledger_events()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE affiliate_user uuid;
BEGIN
  IF TG_OP <> 'INSERT'
    OR NEW.account_type IS DISTINCT FROM 'affiliate'
    OR NEW.entry_type NOT IN ('affiliate_commission','vendor_referral_commission') THEN
    RETURN NEW;
  END IF;
  SELECT user_id INTO affiliate_user
  FROM public.affiliates
  WHERE id = NEW.account_id;
  IF affiliate_user IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM public.create_boutique_notification(
    affiliate_user, NULL, 'affiliate',
    CASE WHEN NEW.entry_type = 'vendor_referral_commission'
      THEN 'affiliate_vendor_referral'
      ELSE 'affiliate_commission'
    END,
    'Nouvo komisyon afilye',
    'Nouvo komisyon ' || NEW.amount::text || ' HTG te anrejistre nan kont afilye ou.',
    '/affiliate-dashboard.html',
    NEW.order_id, NULL,
    jsonb_build_object('amount', NEW.amount, 'currency', 'HTG', 'entry_type', NEW.entry_type),
    'affiliate:commission:' || NEW.id::text
  );
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Affiliate WhatsApp ledger notification failed for ledger entry %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.handle_affiliate_whatsapp_payout_events()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  affiliate_user uuid;
  notification_type text;
  notification_title text;
  notification_message text;
  event_key text;
BEGIN
  IF NEW.account_type IS DISTINCT FROM 'affiliate' OR NEW.affiliate_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT user_id INTO affiliate_user
  FROM public.affiliates
  WHERE id = NEW.affiliate_id;
  IF affiliate_user IS NULL THEN
    RETURN NEW;
  END IF;
  notification_type := 'affiliate_payout_status';
  notification_title := 'Mizajou peman afilye';
  notification_message := 'Demann retrè ' || NEW.amount::text || ' HTG gen estati: ' || NEW.status || '.';
  event_key := 'affiliate:payout:' || NEW.id::text || ':' || NEW.status;
  IF TG_OP = 'INSERT' THEN
    notification_type := 'affiliate_payout_requested';
    notification_title := 'Demann retrè afilye voye';
    notification_message := 'Demann retrè ' || NEW.amount::text || ' HTG sou ' || NEW.method || ' te voye.';
  END IF;
  PERFORM public.create_boutique_notification(
    affiliate_user, NULL, 'affiliate', notification_type,
    notification_title, notification_message,
    '/affiliate-dashboard.html', NULL, NULL,
    jsonb_build_object(
      'amount', NEW.amount, 'currency', 'HTG', 'status', NEW.status,
      'payment_method', NEW.method, 'payment_reference', NEW.payment_reference
    ),
    event_key
  );
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Affiliate WhatsApp payout notification failed for payout %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$$;
