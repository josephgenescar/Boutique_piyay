BEGIN;

CREATE TABLE IF NOT EXISTS public.whatsapp_notification_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id IS TRUE),
  enabled boolean NOT NULL DEFAULT false,
  admin_phone_e164 text,
  categories jsonb NOT NULL DEFAULT '{
    "order_new": true,
    "order_status": true,
    "vendor_registration": true,
    "account_registration": true,
    "product_review": true,
    "payment": true,
    "vendor_account": true,
    "vendor_product": true,
    "affiliate_account": false,
    "affiliate_commission": false,
    "affiliate_payout": false
  }'::jsonb,
  unit_cost numeric(10,4) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  cost_currency text NOT NULL DEFAULT 'USD' CHECK (cost_currency ~ '^[A-Z]{3}$'),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.whatsapp_notification_settings (id)
VALUES (true)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.whatsapp_vendor_notification_settings (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  phone_e164 text,
  verified_at timestamptz,
  enabled boolean NOT NULL DEFAULT false,
  consented_at timestamptz,
  disabled_at timestamptz,
  categories jsonb NOT NULL DEFAULT '{
    "order_new": true,
    "order_status": true,
    "payment": true,
    "vendor_account": true,
    "vendor_product": true
  }'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (phone_e164 IS NULL OR phone_e164 ~ '^[+][1-9][0-9]{7,14}$')
);

CREATE TABLE IF NOT EXISTS public.whatsapp_verification_challenges (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  phone_e164 text NOT NULL CHECK (phone_e164 ~ '^[+][1-9][0-9]{7,14}$'),
  code_hash text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  send_count integer NOT NULL DEFAULT 1 CHECK (send_count > 0),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  last_sent_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.whatsapp_notification_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid REFERENCES public.notifications(id) ON DELETE SET NULL,
  event_key text NOT NULL,
  recipient_role text NOT NULL CHECK (recipient_role IN ('admin','vendor')),
  recipient_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  category text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','sending','sent','delivered','read','failed','skipped')),
  provider_message_id text,
  error_message text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 1),
  cost_estimate numeric(10,4) NOT NULL DEFAULT 0 CHECK (cost_estimate >= 0),
  cost_currency text NOT NULL DEFAULT 'USD' CHECK (cost_currency ~ '^[A-Z]{3}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (recipient_role = 'admin' AND recipient_user_id IS NULL)
    OR (recipient_role IN ('vendor','affiliate') AND recipient_user_id IS NOT NULL)
  )
);

DO $$
DECLARE constraint_row record;
BEGIN
  FOR constraint_row IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.whatsapp_notification_logs'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%recipient_role%'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.whatsapp_notification_logs DROP CONSTRAINT %I',
      constraint_row.conname
    );
  END LOOP;
END;
$$;
ALTER TABLE public.whatsapp_notification_logs
  ADD CONSTRAINT whatsapp_notification_logs_recipient_role_check
  CHECK (recipient_role IN ('admin','vendor','affiliate'));
ALTER TABLE public.whatsapp_notification_logs
  ADD CONSTRAINT whatsapp_notification_logs_affiliate_target_check
  CHECK (
    (recipient_role = 'admin' AND recipient_user_id IS NULL)
    OR (recipient_role IN ('vendor','affiliate') AND recipient_user_id IS NOT NULL)
  );

CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_notification_admin_event_unique
  ON public.whatsapp_notification_logs(event_key)
  WHERE recipient_role = 'admin';
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_notification_vendor_event_unique
  ON public.whatsapp_notification_logs(event_key, recipient_user_id)
  WHERE recipient_role = 'vendor';
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_notification_affiliate_event_unique
  ON public.whatsapp_notification_logs(event_key, recipient_user_id)
  WHERE recipient_role = 'affiliate';
CREATE INDEX IF NOT EXISTS whatsapp_notification_logs_status_created_idx
  ON public.whatsapp_notification_logs(status, created_at);
CREATE INDEX IF NOT EXISTS whatsapp_notification_logs_provider_message_idx
  ON public.whatsapp_notification_logs(provider_message_id)
  WHERE provider_message_id IS NOT NULL;

ALTER TABLE public.whatsapp_notification_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_vendor_notification_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_verification_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_notification_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.whatsapp_notification_settings
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.whatsapp_vendor_notification_settings
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.whatsapp_verification_challenges
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.whatsapp_notification_logs
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.whatsapp_notification_settings TO service_role;
GRANT ALL ON TABLE public.whatsapp_vendor_notification_settings TO service_role;
GRANT ALL ON TABLE public.whatsapp_verification_challenges TO service_role;
GRANT ALL ON TABLE public.whatsapp_notification_logs TO service_role;
GRANT SELECT ON TABLE public.whatsapp_notification_logs TO authenticated;

DROP POLICY IF EXISTS "Admins read WhatsApp delivery logs"
  ON public.whatsapp_notification_logs;
CREATE POLICY "Admins read WhatsApp delivery logs"
  ON public.whatsapp_notification_logs FOR SELECT TO authenticated
  USING (public.is_boutique_admin());

CREATE OR REPLACE FUNCTION public.begin_whatsapp_verification(
  p_user_id uuid,
  p_phone_e164 text,
  p_code_hash text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE changed_user uuid;
BEGIN
  IF p_phone_e164 !~ '^[+][1-9][0-9]{7,14}$'
    OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid WhatsApp verification request';
  END IF;

  INSERT INTO public.whatsapp_verification_challenges (
    user_id, phone_e164, code_hash, expires_at, attempts, send_count,
    window_started_at, last_sent_at
  )
  VALUES (p_user_id, p_phone_e164, p_code_hash, now() + interval '10 minutes',
    0, 1, now(), now())
  ON CONFLICT (user_id) DO UPDATE SET
    phone_e164 = EXCLUDED.phone_e164,
    code_hash = EXCLUDED.code_hash,
    expires_at = EXCLUDED.expires_at,
    attempts = 0,
    send_count = CASE
      WHEN now() - public.whatsapp_verification_challenges.window_started_at >= interval '1 hour' THEN 1
      ELSE public.whatsapp_verification_challenges.send_count + 1
    END,
    window_started_at = CASE
      WHEN now() - public.whatsapp_verification_challenges.window_started_at >= interval '1 hour' THEN now()
      ELSE public.whatsapp_verification_challenges.window_started_at
    END,
    last_sent_at = now()
  WHERE now() - public.whatsapp_verification_challenges.window_started_at >= interval '1 hour'
    OR (
      public.whatsapp_verification_challenges.send_count < 3
      AND now() - public.whatsapp_verification_challenges.last_sent_at >= interval '1 minute'
    )
  RETURNING user_id INTO changed_user;

  RETURN changed_user IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.consume_whatsapp_verification_attempt(
  p_user_id uuid,
  p_code_hash text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE stored_hash text;
BEGIN
  SELECT code_hash INTO stored_hash
  FROM public.whatsapp_verification_challenges
  WHERE user_id = p_user_id
    AND expires_at > now()
    AND attempts < 5
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  UPDATE public.whatsapp_verification_challenges
  SET attempts = attempts + 1,
      expires_at = CASE
        WHEN stored_hash = p_code_hash THEN now()
        ELSE expires_at
      END
  WHERE user_id = p_user_id;

  RETURN stored_hash = p_code_hash;
END;
$$;

REVOKE ALL ON FUNCTION public.begin_whatsapp_verification(uuid,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.consume_whatsapp_verification_attempt(uuid,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_whatsapp_verification(uuid,text,text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.consume_whatsapp_verification_attempt(uuid,text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.whatsapp_category_for_notification(
  p_recipient_role text,
  p_type text,
  p_metadata jsonb
)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN p_recipient_role = 'admin' AND p_type = 'new_order' THEN 'order_new'
    WHEN p_recipient_role = 'vendor' AND p_type = 'new_order' THEN 'order_new'
    WHEN p_type IN ('order_status','order_cancelled')
      AND COALESCE(p_metadata ->> 'status', '') IN ('paid','refunded') THEN 'payment'
    WHEN p_type IN ('order_status','order_cancelled') THEN 'order_status'
    WHEN p_recipient_role = 'admin'
      AND p_type IN ('new_vendor_registration','new_affiliate_registration') THEN 'vendor_registration'
    WHEN p_recipient_role = 'admin' AND p_type = 'new_customer_registration' THEN 'account_registration'
    WHEN p_recipient_role = 'admin' AND p_type = 'product_approval_request' THEN 'product_review'
    WHEN p_type IN ('payment_issue','payment_failed','payment_confirmed','withdrawal_request','withdrawal_success') THEN 'payment'
    WHEN p_recipient_role = 'vendor' AND p_type IN ('vendor_approved','vendor_account_update') THEN 'vendor_account'
    WHEN p_recipient_role = 'vendor' AND p_type IN ('product_submitted','product_approved','product_rejected') THEN 'vendor_product'
    WHEN p_recipient_role = 'affiliate' AND p_type IN ('registration_confirmed','affiliate_approved','affiliate_account_update') THEN 'affiliate_account'
    WHEN p_recipient_role = 'affiliate' AND p_type IN ('affiliate_commission','affiliate_sale','affiliate_vendor_referral') THEN 'affiliate_commission'
    WHEN p_recipient_role = 'affiliate' AND p_type IN ('affiliate_payout_requested','affiliate_payout_status','payout_requested','payout_status') THEN 'affiliate_payout'
    ELSE NULL
  END
$$;

CREATE OR REPLACE FUNCTION public.enqueue_boutique_whatsapp_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  notification_category text;
  global_settings public.whatsapp_notification_settings%ROWTYPE;
  vendor_settings public.whatsapp_vendor_notification_settings%ROWTYPE;
  dedupe_key text;
BEGIN
  IF NEW.recipient_role NOT IN ('admin','vendor','affiliate') THEN
    RETURN NEW;
  END IF;

  notification_category := public.whatsapp_category_for_notification(
    NEW.recipient_role, NEW.type, COALESCE(NEW.metadata, '{}'::jsonb)
  );
  IF notification_category IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO global_settings
  FROM public.whatsapp_notification_settings
  WHERE id = true;
  IF NOT FOUND OR NOT global_settings.enabled
    OR COALESCE((global_settings.categories ->> notification_category)::boolean, false) IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  dedupe_key := COALESCE(NEW.event_key, 'notification:' || NEW.id::text);

  IF NEW.recipient_role = 'admin' THEN
    IF NEW.type = 'new_order' AND NULLIF(NEW.metadata ->> 'order_group_id', '') IS NOT NULL THEN
      dedupe_key := 'order:new-group:' || (NEW.metadata ->> 'order_group_id');
    ELSIF notification_category = 'payment'
      AND NULLIF(NEW.metadata ->> 'order_group_id', '') IS NOT NULL THEN
      dedupe_key := 'payment:' || (NEW.metadata ->> 'order_group_id') || ':' ||
        COALESCE(NEW.metadata ->> 'payment_status', NEW.metadata ->> 'status', 'updated');
    ELSE
      dedupe_key := regexp_replace(
        dedupe_key,
        ':[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
        ''
      );
    END IF;
    IF COALESCE(global_settings.admin_phone_e164, '') = '' THEN
      RETURN NEW;
    END IF;

    INSERT INTO public.whatsapp_notification_logs (
      notification_id, event_key, recipient_role, category
    )
    VALUES (NEW.id, dedupe_key, 'admin', notification_category)
    ON CONFLICT DO NOTHING;
    RETURN NEW;
  END IF;

  IF NEW.recipient_role = 'affiliate' THEN
    IF NEW.user_id IS NULL THEN
      RETURN NEW;
    END IF;
    SELECT * INTO vendor_settings
    FROM public.whatsapp_vendor_notification_settings
    WHERE user_id = NEW.user_id;
    IF NOT FOUND OR NOT vendor_settings.enabled OR vendor_settings.verified_at IS NULL
      OR COALESCE(vendor_settings.phone_e164, '') = ''
      OR COALESCE((vendor_settings.categories ->> notification_category)::boolean, false) IS NOT TRUE THEN
      RETURN NEW;
    END IF;
    INSERT INTO public.whatsapp_notification_logs (
      notification_id, event_key, recipient_role, recipient_user_id, category
    )
    VALUES (NEW.id, dedupe_key, 'affiliate', NEW.user_id, notification_category)
    ON CONFLICT DO NOTHING;
    RETURN NEW;
  END IF;

  IF NEW.user_id IS NULL OR NEW.seller_id IS DISTINCT FROM NEW.user_id THEN
    RETURN NEW;
  END IF;

  SELECT * INTO vendor_settings
  FROM public.whatsapp_vendor_notification_settings
  WHERE user_id = NEW.user_id;
  IF NOT FOUND OR NOT vendor_settings.enabled OR vendor_settings.verified_at IS NULL
    OR COALESCE(vendor_settings.phone_e164, '') = ''
    OR COALESCE((vendor_settings.categories ->> notification_category)::boolean, false) IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.whatsapp_notification_logs (
    notification_id, event_key, recipient_role, recipient_user_id, category
  )
  VALUES (NEW.id, dedupe_key, 'vendor', NEW.user_id, notification_category)
  ON CONFLICT DO NOTHING;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'WhatsApp queue insertion failed for notification %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.whatsapp_category_for_notification(text,text,jsonb)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enqueue_boutique_whatsapp_notification()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_boutique_whatsapp_notification_queue
  ON public.notifications;
CREATE TRIGGER trigger_boutique_whatsapp_notification_queue
AFTER INSERT ON public.notifications
FOR EACH ROW
EXECUTE FUNCTION public.enqueue_boutique_whatsapp_notification();

CREATE OR REPLACE FUNCTION public.handle_marketplace_payment_whatsapp_events()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  admin record;
BEGIN
  IF NEW.payment_status NOT IN ('pending_verification','failed','expired','refunded') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.payment_status IS NOT DISTINCT FROM OLD.payment_status THEN
    RETURN NEW;
  END IF;

  FOR admin IN SELECT id FROM public.profiles WHERE role = 'admin'
  LOOP
    PERFORM public.create_boutique_notification(
      admin.id,
      NULL,
      'admin',
      'payment_issue',
      'Alèt peman Boutique Piyay',
      'Kòmand ' || NEW.order_group_id || ' gen estati peman: ' || NEW.payment_status ||
        ' (' || NEW.expected_amount::text || ' ' || NEW.currency || ').',
      '/admin-stats.html',
      NULL,
      NULL,
      jsonb_build_object(
        'order_group_id', NEW.order_group_id,
        'amount', NEW.expected_amount,
        'currency', NEW.currency,
        'payment_status', NEW.payment_status,
        'payment_method', NEW.payment_method
      ),
      'payment:status:' || NEW.order_group_id || ':' || NEW.payment_status || ':' || admin.id::text
    );
  END LOOP;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'WhatsApp payment alert creation failed for payment %: %', NEW.order_group_id, SQLERRM;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_marketplace_payment_whatsapp_events()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trigger_marketplace_payment_whatsapp_events
  ON public.marketplace_payments;
CREATE TRIGGER trigger_marketplace_payment_whatsapp_events
AFTER INSERT OR UPDATE OF payment_status ON public.marketplace_payments
FOR EACH ROW
EXECUTE FUNCTION public.handle_marketplace_payment_whatsapp_events();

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
REVOKE ALL ON FUNCTION public.handle_affiliate_whatsapp_ledger_events()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trigger_affiliate_whatsapp_ledger_events
  ON public.ledger_entries;
CREATE TRIGGER trigger_affiliate_whatsapp_ledger_events
AFTER INSERT ON public.ledger_entries
FOR EACH ROW
EXECUTE FUNCTION public.handle_affiliate_whatsapp_ledger_events();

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
REVOKE ALL ON FUNCTION public.handle_affiliate_whatsapp_payout_events()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trigger_affiliate_whatsapp_payout_events
  ON public.payout_requests;
CREATE TRIGGER trigger_affiliate_whatsapp_payout_events
AFTER INSERT OR UPDATE OF status ON public.payout_requests
FOR EACH ROW
EXECUTE FUNCTION public.handle_affiliate_whatsapp_payout_events();

CREATE OR REPLACE FUNCTION public.claim_whatsapp_notification_batch(p_limit integer DEFAULT 100)
RETURNS SETOF public.whatsapp_notification_logs
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH candidates AS (
    SELECT id
    FROM public.whatsapp_notification_logs
    WHERE status = 'pending'
    ORDER BY created_at, id
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 100), 100))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.whatsapp_notification_logs AS log
  SET status = 'sending',
      attempts = 1,
      updated_at = now()
  FROM candidates
  WHERE log.id = candidates.id
  RETURNING log.*;
$$;

  CREATE OR REPLACE FUNCTION public.get_whatsapp_monthly_stats(p_month_start timestamptz)
  RETURNS TABLE(status text, cost_currency text, message_count bigint, cost_total numeric)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT log.status, log.cost_currency, count(*)::bigint, COALESCE(sum(log.cost_estimate), 0)
    FROM public.whatsapp_notification_logs AS log
    WHERE log.created_at >= p_month_start
    GROUP BY log.status, log.cost_currency
  $$;

REVOKE ALL ON FUNCTION public.claim_whatsapp_notification_batch(integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_whatsapp_notification_batch(integer)
  TO service_role;
  REVOKE ALL ON FUNCTION public.get_whatsapp_monthly_stats(timestamptz)
    FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.get_whatsapp_monthly_stats(timestamptz)
    TO service_role;

COMMIT;
