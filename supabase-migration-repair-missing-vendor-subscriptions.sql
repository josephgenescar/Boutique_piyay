-- Apply after supabase-migration-paid-promotions-subscriptions.sql.
-- Restore trials only for active sellers with an approved application and verified registration payment.

BEGIN;

CREATE OR REPLACE FUNCTION public.ensure_active_seller_subscription()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = 'off'
AS $$
BEGIN
  IF NEW.role NOT IN ('seller', 'admin') OR NEW.is_active_seller IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  IF NEW.role = 'admin' THEN
    INSERT INTO public.vendor_subscriptions (
      user_id,
      status,
      trial_ends_at
    )
    VALUES (
      NEW.id,
      'trial',
      pg_catalog.now() + interval '3 months'
    )
    ON CONFLICT (user_id) DO NOTHING;
  END IF;

  INSERT INTO public.vendor_subscriptions (
    user_id,
    application_id,
    referred_by_affiliate_id,
    status,
    trial_ends_at
  )
  SELECT
    NEW.id,
    application.id,
    application.referred_by_affiliate_id,
    'trial',
    application.reviewed_at + interval '3 months'
  FROM public.vendor_applications AS application
  WHERE application.user_id = NEW.id
    AND application.status = 'approved'
    AND application.reviewed_at IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.vendor_registration_payments AS payment
      WHERE payment.id = (
        SELECT latest_payment.id
        FROM public.vendor_registration_payments AS latest_payment
        WHERE latest_payment.application_id = application.id
        ORDER BY latest_payment.created_at DESC
        LIMIT 1
      )
        AND payment.status = 'paid'
        AND payment.expected_amount = 1000
    )
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;
ALTER FUNCTION public.ensure_active_seller_subscription() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.ensure_active_seller_subscription() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS ensure_active_seller_subscription ON public.profiles;
CREATE TRIGGER ensure_active_seller_subscription
  AFTER INSERT OR UPDATE OF role, is_active_seller ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.ensure_active_seller_subscription();

DO $$
DECLARE
  backfilled_count integer;
BEGIN
  INSERT INTO public.vendor_subscriptions (
    user_id,
    application_id,
    referred_by_affiliate_id,
    status,
    trial_ends_at
  )
  SELECT
    profile.id,
    application.id,
    application.referred_by_affiliate_id,
    'trial',
    application.reviewed_at + interval '3 months'
  FROM public.profiles AS profile
  JOIN public.vendor_applications AS application
    ON application.user_id = profile.id
  WHERE profile.role = 'seller'
    AND profile.is_active_seller IS TRUE
    AND application.status = 'approved'
    AND application.reviewed_at IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.vendor_registration_payments AS payment
      WHERE payment.id = (
        SELECT latest_payment.id
        FROM public.vendor_registration_payments AS latest_payment
        WHERE latest_payment.application_id = application.id
        ORDER BY latest_payment.created_at DESC
        LIMIT 1
      )
        AND payment.status = 'paid'
        AND payment.expected_amount = 1000
    )
  ON CONFLICT (user_id) DO NOTHING;

  GET DIAGNOSTICS backfilled_count = ROW_COUNT;

  INSERT INTO public.vendor_subscriptions (
    user_id,
    status,
    trial_ends_at
  )
  SELECT
    profile.id,
    'trial',
    pg_catalog.now() + interval '3 months'
  FROM public.profiles AS profile
  WHERE profile.role = 'admin'
    AND profile.is_active_seller IS TRUE
  ON CONFLICT (user_id) DO NOTHING;

  RAISE NOTICE 'Ensured active admin sellers have trial subscriptions.';
  RAISE NOTICE 'Created % missing verified seller subscriptions.', backfilled_count;
END;
$$;

COMMIT;
