-- Apply after the notification center/hardening, marketplace, vendor application,
-- affiliate, and paid promotion/subscription migrations.
-- Adds notifications for missing operational events and public product launches.
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.notifications') IS NULL
    OR to_regclass('public.notification_delivery_logs') IS NULL
    OR to_regclass('public.notification_preferences') IS NULL
    OR to_regclass('public.push_subscriptions') IS NULL
    OR to_regprocedure(
      'public.create_boutique_notification(uuid,uuid,text,text,text,text,text,uuid,uuid,jsonb,text,boolean)'
    ) IS NULL THEN
    RAISE EXCEPTION
      'Apply the push notification center and notification-flow-hardening migrations before this migration.';
  END IF;
  IF to_regclass('public.vendor_applications') IS NULL
    OR to_regclass('public.vendor_registration_payments') IS NULL
    OR to_regclass('public.vendor_subscription_payments') IS NULL
    OR to_regclass('public.product_promotions') IS NULL
    OR to_regclass('public.marketplace_payments') IS NULL
    OR to_regclass('public.payout_requests') IS NULL
    OR to_regclass('public.ledger_entry_events') IS NULL
    OR to_regprocedure('public.is_seller_subscription_current(uuid)') IS NULL THEN
    RAISE EXCEPTION
      'Apply the vendor, marketplace, affiliate, and paid promotion/subscription migrations before this migration.';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_publicly_approved_product()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.is_approved IS NOT TRUE
    OR COALESCE(NEW.stock, 0) <= 0
    OR NEW.seller_id IS NULL
    OR (TG_OP = 'UPDATE' AND OLD.is_approved IS TRUE)
    OR NOT EXISTS (
      SELECT 1
      FROM public.profiles seller
      WHERE seller.id = NEW.seller_id
        AND seller.is_active_seller IS TRUE
    )
    OR NOT public.is_seller_subscription_current(NEW.seller_id) THEN
    RETURN NEW;
  END IF;

  PERFORM public.create_boutique_notification(
    NULL, NULL, 'public_subscribers', 'new_product',
    'Nouvo pwodwi disponib',
    left(COALESCE(NULLIF(btrim(NEW.title), ''), 'Yon nouvo pwodwi'), 72)
      || CASE
        WHEN NULLIF(btrim(NEW.category), '') IS NOT NULL
          THEN ' • ' || left(btrim(NEW.category), 32)
        ELSE ''
      END
      || CASE
        WHEN NEW.price IS NOT NULL
          THEN ' • ' || pg_catalog.to_char(NEW.price, 'FM999G999G999G990D00') || ' HTG'
        ELSE ''
      END
      || '. Dekouvri l kounye a!',
    '/pwodwi-machann.html?id=' || NEW.id::text,
    NULL, NEW.id,
    pg_catalog.jsonb_build_object(
      'product_id', NEW.id,
      'product_title', NEW.title,
      'category', NEW.category,
      'price', NEW.price
    ),
    'product:public:' || NEW.id::text,
    false
  );
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_publicly_approved_product()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trigger_public_product_push ON public.user_products;
CREATE TRIGGER trigger_public_product_push
AFTER INSERT OR UPDATE OF is_approved ON public.user_products
FOR EACH ROW EXECUTE FUNCTION public.notify_publicly_approved_product();

CREATE OR REPLACE FUNCTION public.notify_vendor_application_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status
    OR NEW.status NOT IN ('needs_info', 'rejected') THEN
    RETURN NEW;
  END IF;

  PERFORM public.create_boutique_notification(
    NEW.user_id, NULL, 'vendor', 'vendor_application_status',
    CASE WHEN NEW.status = 'needs_info'
      THEN 'Aplikasyon an bezwen enfòmasyon'
      ELSE 'Mizajou sou aplikasyon machann ou'
    END,
    CASE WHEN NEW.status = 'needs_info'
      THEN 'Administratè a bezwen plis enfòmasyon pou aplikasyon boutik ou. ' ||
        COALESCE(NULLIF(pg_catalog.btrim(NEW.admin_message), ''), 'Tanpri tcheke aplikasyon ou.')
      ELSE 'Aplikasyon boutik ou pa apwouve. ' ||
        COALESCE(NULLIF(pg_catalog.btrim(NEW.admin_message), ''), 'Tcheke estati aplikasyon ou pou plis detay.')
    END,
    '/vendor-application-status.html', NULL, NULL,
    pg_catalog.jsonb_build_object('status', NEW.status),
    'vendor:application:' || NEW.id::text || ':' || NEW.status,
    false
  );
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_vendor_application_status()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trigger_vendor_application_status_push ON public.vendor_applications;
CREATE TRIGGER trigger_vendor_application_status_push
AFTER UPDATE OF status ON public.vendor_applications
FOR EACH ROW EXECUTE FUNCTION public.notify_vendor_application_status();

CREATE OR REPLACE FUNCTION public.notify_vendor_registration_payment_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  payment_message text;
  admin record;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  IF NEW.status NOT IN ('paid', 'refund_due', 'refunded', 'failed') THEN
    RETURN NEW;
  END IF;

  payment_message := CASE NEW.status
    WHEN 'paid' THEN 'Peman frè enskripsyon 1,000 HTG la konfime. Aplikasyon boutik ou ap tann desizyon final la.'
    WHEN 'refund_due' THEN 'Aplikasyon an pa kontinye; frè enskripsyon an ap tann ranbousman.'
    WHEN 'refunded' THEN 'Ranbousman frè enskripsyon boutik ou a fèt.'
    ELSE 'Peman frè enskripsyon an pa t konfime. Tcheke peman an oswa kontakte sipò.'
  END;

  PERFORM public.create_boutique_notification(
    NEW.user_id, NULL, 'vendor', 'vendor_registration_payment',
    'Mizajou peman enskripsyon machann', payment_message,
    '/vendor-application-status.html', NULL, NULL,
    pg_catalog.jsonb_build_object(
      'status', NEW.status, 'amount', NEW.expected_amount, 'currency', NEW.currency,
      'order_id', NEW.order_id
    ),
    'vendor:registration-payment:' || NEW.id::text || ':' || NEW.status,
    false
  );

  FOR admin IN SELECT id FROM public.profiles WHERE role = 'admin'
  LOOP
    PERFORM public.create_boutique_notification(
      admin.id, NULL, 'admin', 'vendor_registration_payment',
      'Mizajou peman enskripsyon machann',
      'Peman enskripsyon pou aplikasyon #' || NEW.application_id::text ||
        ' gen estati ' || NEW.status || ' (' || NEW.expected_amount::text || ' ' || NEW.currency || ').',
      '/admin-stats.html', NULL, NULL,
      pg_catalog.jsonb_build_object(
        'application_id', NEW.application_id, 'user_id', NEW.user_id,
        'status', NEW.status, 'amount', NEW.expected_amount, 'currency', NEW.currency
      ),
      'vendor:registration-payment:' || NEW.id::text || ':' || NEW.status || ':admin:' || admin.id::text,
      false
    );
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_vendor_registration_payment_status()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trigger_vendor_registration_payment_push
  ON public.vendor_registration_payments;
CREATE TRIGGER trigger_vendor_registration_payment_push
AFTER INSERT OR UPDATE OF status ON public.vendor_registration_payments
FOR EACH ROW EXECUTE FUNCTION public.notify_vendor_registration_payment_status();

CREATE OR REPLACE FUNCTION public.notify_marketplace_payment_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  payment_message text;
  seller record;
  admin record;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.payment_status IS NOT DISTINCT FROM OLD.payment_status THEN
    RETURN NEW;
  END IF;
  IF NEW.payment_status NOT IN ('pending_verification', 'failed', 'expired', 'refunded') THEN
    RETURN NEW;
  END IF;

  payment_message := CASE NEW.payment_status
    WHEN 'pending_verification' THEN 'Nou resevwa prèv peman kòmand #' || NEW.order_group_id || '; n ap verifye li.'
    WHEN 'failed' THEN 'Peman kòmand #' || NEW.order_group_id || ' lan pa konfime. Tcheke detay peman an oswa kontakte sipò.'
    WHEN 'expired' THEN 'Tan pou peye kòmand #' || NEW.order_group_id || ' lan fini. Rekòmanse peman an si ou toujou vle kòmand lan.'
    ELSE 'Peman kòmand #' || NEW.order_group_id || ' lan ranbouse.'
  END;

  IF NEW.customer_id IS NOT NULL THEN
    PERFORM public.create_boutique_notification(
      NEW.customer_id, NULL, 'customer', 'payment_status',
      'Mizajou sou peman kòmand ou', payment_message,
      '/account.html', NULL, NULL,
      pg_catalog.jsonb_build_object(
        'order_group_id', NEW.order_group_id, 'payment_status', NEW.payment_status
      ),
      'payment:customer:' || NEW.order_group_id || ':' || NEW.payment_status || ':' || NEW.customer_id::text,
      false
    );
  END IF;

  FOR seller IN
    SELECT DISTINCT order_row.seller_id
    FROM public.orders order_row
    WHERE order_row.order_group_id = NEW.order_group_id
      AND order_row.seller_id IS NOT NULL
  LOOP
    PERFORM public.create_boutique_notification(
      seller.seller_id, seller.seller_id, 'vendor', 'payment_status',
      'Mizajou sou peman yon kòmand',
      'Peman pou kòmand #' || NEW.order_group_id || ' gen estati: ' || NEW.payment_status || '.',
      '/dashboard.html', NULL, NULL,
      pg_catalog.jsonb_build_object(
        'order_group_id', NEW.order_group_id, 'payment_status', NEW.payment_status
      ),
      'payment:seller:' || NEW.order_group_id || ':' || NEW.payment_status || ':' || seller.seller_id::text,
      false
    );
  END LOOP;

  FOR admin IN SELECT id FROM public.profiles WHERE role = 'admin'
  LOOP
    PERFORM public.create_boutique_notification(
      admin.id, NULL, 'admin', 'payment_issue',
      'Alèt peman Boutique Piyay',
      'Kòmand ' || NEW.order_group_id || ' gen estati peman: ' || NEW.payment_status ||
        ' (' || NEW.expected_amount::text || ' ' || NEW.currency || ').',
      '/admin-stats.html', NULL, NULL,
      pg_catalog.jsonb_build_object(
        'order_group_id', NEW.order_group_id,
        'amount', NEW.expected_amount,
        'currency', NEW.currency,
        'payment_status', NEW.payment_status,
        'payment_method', NEW.payment_method
      ),
      'payment:status:' || NEW.order_group_id || ':' || NEW.payment_status || ':' || admin.id::text,
      false
    );
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_marketplace_payment_status()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trigger_marketplace_payment_status_push ON public.marketplace_payments;
CREATE TRIGGER trigger_marketplace_payment_status_push
AFTER INSERT OR UPDATE OF payment_status ON public.marketplace_payments
FOR EACH ROW EXECUTE FUNCTION public.notify_marketplace_payment_status();

CREATE OR REPLACE FUNCTION public.notify_vendor_subscription_payment_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  payment_message text;
  admin record;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  IF NEW.status NOT IN ('paid', 'failed', 'expired') THEN
    RETURN NEW;
  END IF;

  payment_message := CASE NEW.status
    WHEN 'paid' THEN 'Peman abònman 1,000 HTG la konfime; abònman machann ou an aktive pou pwochen peryòd la.'
    WHEN 'expired' THEN 'Demann peman abònman machann ou a ekspire. Kòmanse yon nouvo peman pou renouvle.'
    ELSE 'Peman abònman machann ou a echwe. Tcheke peman an oswa eseye ankò.'
  END;
  PERFORM public.create_boutique_notification(
    NEW.user_id, NEW.user_id, 'vendor', 'vendor_subscription_payment',
    'Mizajou abònman machann', payment_message,
    '/dashboard.html', NULL, NULL,
    pg_catalog.jsonb_build_object(
      'status', NEW.status, 'amount', NEW.expected_amount, 'currency', NEW.currency,
      'order_id', NEW.order_id
    ),
    'vendor:subscription-payment:' || NEW.id::text || ':' || NEW.status,
    false
  );

  FOR admin IN SELECT id FROM public.profiles WHERE role = 'admin'
  LOOP
    PERFORM public.create_boutique_notification(
      admin.id, NULL, 'admin', 'vendor_subscription_payment',
      'Mizajou peman abònman machann',
      'Peman abònman machann #' || NEW.user_id::text || ' gen estati ' || NEW.status ||
        ' (' || NEW.expected_amount::text || ' ' || NEW.currency || ').',
      '/admin-stats.html', NULL, NULL,
      pg_catalog.jsonb_build_object(
        'user_id', NEW.user_id, 'status', NEW.status,
        'amount', NEW.expected_amount, 'currency', NEW.currency
      ),
      'vendor:subscription-payment:' || NEW.id::text || ':' || NEW.status || ':admin:' || admin.id::text,
      false
    );
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_vendor_subscription_payment_status()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trigger_vendor_subscription_payment_push
  ON public.vendor_subscription_payments;
CREATE TRIGGER trigger_vendor_subscription_payment_push
AFTER INSERT OR UPDATE OF status ON public.vendor_subscription_payments
FOR EACH ROW EXECUTE FUNCTION public.notify_vendor_subscription_payment_status();

CREATE OR REPLACE FUNCTION public.notify_product_promotion_payment_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  product_title text;
  payment_message text;
  admin record;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  IF NEW.status NOT IN ('paid', 'failed', 'expired', 'refunded') THEN
    RETURN NEW;
  END IF;

  SELECT product.title INTO product_title
  FROM public.user_products product
  WHERE product.id = NEW.product_id;

  payment_message := CASE NEW.status
    WHEN 'paid' THEN 'Peman 500 HTG konfime; pwomosyon pou pwodwi "' ||
      COALESCE(product_title, 'Pwodwi a') || '" aktive.'
    WHEN 'expired' THEN 'Demann peman pwomosyon pwodwi "' ||
      COALESCE(product_title, 'Pwodwi a') || '" ekspire. Eseye ankò si ou toujou vle pwomosyon an.'
    WHEN 'refunded' THEN 'Peman pwomosyon pwodwi "' ||
      COALESCE(product_title, 'Pwodwi a') || '" ranbouse.'
    ELSE 'Peman pwomosyon pwodwi "' ||
      COALESCE(product_title, 'Pwodwi a') || '" pa t konfime. Tcheke peman an oswa eseye ankò.'
  END;

  PERFORM public.create_boutique_notification(
    NEW.seller_id, NEW.seller_id, 'vendor', 'product_promotion_payment',
    'Mizajou peman pwomosyon', payment_message,
    '/dashboard.html', NULL, NEW.product_id,
    pg_catalog.jsonb_build_object(
      'status', NEW.status, 'amount', NEW.expected_amount, 'currency', NEW.currency,
      'product_id', NEW.product_id, 'order_id', NEW.order_id
    ),
    'product:promotion-payment:' || NEW.id::text || ':' || NEW.status,
    false
  );

  FOR admin IN SELECT id FROM public.profiles WHERE role = 'admin'
  LOOP
    PERFORM public.create_boutique_notification(
      admin.id, NULL, 'admin', 'product_promotion_payment',
      'Mizajou peman pwomosyon pwodwi',
      'Pwomosyon pou "' || COALESCE(product_title, 'Pwodwi') || '" gen estati ' ||
        NEW.status || ' (' || NEW.expected_amount::text || ' ' || NEW.currency || ').',
      '/admin-stats.html', NULL, NEW.product_id,
      pg_catalog.jsonb_build_object(
        'status', NEW.status, 'amount', NEW.expected_amount, 'currency', NEW.currency,
        'product_id', NEW.product_id, 'seller_id', NEW.seller_id
      ),
      'product:promotion-payment:' || NEW.id::text || ':' || NEW.status || ':admin:' || admin.id::text,
      false
    );
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_product_promotion_payment_status()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trigger_product_promotion_payment_push ON public.product_promotions;
CREATE TRIGGER trigger_product_promotion_payment_push
AFTER INSERT OR UPDATE OF status ON public.product_promotions
FOR EACH ROW EXECUTE FUNCTION public.notify_product_promotion_payment_status();

CREATE OR REPLACE FUNCTION public.notify_supplier_payout_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  status_label text;
  payout_message text;
  admin record;
BEGIN
  IF NEW.account_type IS DISTINCT FROM 'supplier'
    OR (TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status) THEN
    RETURN NEW;
  END IF;

  status_label := CASE NEW.status
    WHEN 'requested' THEN 'resevwa'
    WHEN 'approved' THEN 'apwouve'
    WHEN 'paid' THEN 'peye'
    WHEN 'rejected' THEN 'refize'
    ELSE NEW.status
  END;
  payout_message := CASE
    WHEN TG_OP = 'INSERT' THEN 'Demann retrè ' || NEW.amount::text ||
      ' HTG ou a sou ' || NEW.method || ' resevwa.'
    ELSE 'Demann retrè ' || NEW.amount::text || ' HTG ou a ' || status_label || '.'
  END;

  PERFORM public.create_boutique_notification(
    NEW.supplier_id, NEW.supplier_id, 'vendor', 'supplier_payout_status',
    'Mizajou demann retrè machann', payout_message,
    '/dashboard.html', NULL, NULL,
    pg_catalog.jsonb_build_object(
      'amount', NEW.amount, 'currency', 'HTG', 'status', NEW.status, 'method', NEW.method
    ),
    'supplier:payout:' || NEW.id::text || ':' || NEW.status,
    false
  );

  FOR admin IN SELECT id FROM public.profiles WHERE role = 'admin'
  LOOP
    PERFORM public.create_boutique_notification(
      admin.id, NULL, 'admin', 'supplier_payout_status',
      CASE WHEN TG_OP = 'INSERT' THEN 'Nouvo demann retrè machann'
        ELSE 'Mizajou demann retrè machann' END,
      'Demann retrè machann #' || NEW.id::text || ' pou ' || NEW.amount::text ||
        ' HTG gen estati ' || status_label || '.',
      '/admin-stats.html', NULL, NULL,
      pg_catalog.jsonb_build_object(
        'supplier_id', NEW.supplier_id, 'amount', NEW.amount,
        'currency', 'HTG', 'status', NEW.status
      ),
      'supplier:payout:' || NEW.id::text || ':' || NEW.status || ':admin:' || admin.id::text,
      false
    );
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_supplier_payout_status()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trigger_supplier_payout_status_push ON public.payout_requests;
CREATE TRIGGER trigger_supplier_payout_status_push
AFTER INSERT OR UPDATE OF status ON public.payout_requests
FOR EACH ROW EXECUTE FUNCTION public.notify_supplier_payout_status();

CREATE OR REPLACE FUNCTION public.notify_affiliate_commission_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  affiliate_user uuid;
  commission_message text;
  notification_type text;
BEGIN
  IF NEW.account_type IS DISTINCT FROM 'affiliate'
    OR NEW.entry_type NOT IN ('affiliate_commission', 'vendor_referral_commission') THEN
    RETURN NEW;
  END IF;

  SELECT user_id INTO affiliate_user
  FROM public.affiliates
  WHERE id = NEW.account_id;
  IF affiliate_user IS NULL THEN
    RETURN NEW;
  END IF;

  commission_message := CASE
    WHEN NEW.status = 'available' THEN
      'Komisyon ' || NEW.amount::text || ' HTG la disponib kounye a nan balans afilye ou.'
    ELSE
      'Nou anrejistre yon komisyon ' || NEW.amount::text ||
        ' HTG nan kont afilye ou. Li poko disponib pou retrè.'
  END;
  notification_type := CASE WHEN NEW.entry_type = 'vendor_referral_commission'
    THEN 'affiliate_vendor_referral' ELSE 'affiliate_commission' END;

  PERFORM public.create_boutique_notification(
    affiliate_user, NULL, 'affiliate', notification_type,
    CASE WHEN NEW.entry_type = 'vendor_referral_commission'
      THEN 'Komisyon referans machann'
      ELSE 'Nouvo komisyon afilye'
    END,
    commission_message, '/affiliate-dashboard.html',
    NEW.order_id, NULL,
    pg_catalog.jsonb_build_object(
      'amount', NEW.amount, 'currency', 'HTG',
      'entry_type', NEW.entry_type, 'status', NEW.status
    ),
    'affiliate:commission:' || NEW.id::text,
    false
  );
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_affiliate_commission_status()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trigger_affiliate_commission_status_push ON public.ledger_entries;
CREATE TRIGGER trigger_affiliate_commission_status_push
AFTER INSERT ON public.ledger_entries
FOR EACH ROW EXECUTE FUNCTION public.notify_affiliate_commission_status();

CREATE OR REPLACE FUNCTION public.notify_affiliate_payout_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  affiliate_user uuid;
  status_label text;
  payout_message text;
BEGIN
  IF NEW.account_type IS DISTINCT FROM 'affiliate'
    OR (TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status) THEN
    RETURN NEW;
  END IF;

  SELECT user_id INTO affiliate_user
  FROM public.affiliates
  WHERE id = NEW.affiliate_id;
  IF affiliate_user IS NULL THEN
    RETURN NEW;
  END IF;

  status_label := CASE NEW.status
    WHEN 'requested' THEN 'resevwa'
    WHEN 'approved' THEN 'apwouve'
    WHEN 'paid' THEN 'peye'
    WHEN 'rejected' THEN 'refize'
    ELSE NEW.status
  END;
  payout_message := CASE
    WHEN TG_OP = 'INSERT' THEN 'Demann retrè ' || NEW.amount::text ||
      ' HTG ou a sou ' || NEW.method || ' resevwa.'
    ELSE 'Demann retrè ' || NEW.amount::text || ' HTG ou a ' || status_label || '.'
  END;

  PERFORM public.create_boutique_notification(
    affiliate_user, NULL, 'affiliate',
    CASE WHEN TG_OP = 'INSERT' THEN 'affiliate_payout_requested' ELSE 'affiliate_payout_status' END,
    CASE WHEN TG_OP = 'INSERT' THEN 'Demann retrè afilye resevwa' ELSE 'Mizajou peman afilye' END,
    payout_message, '/affiliate-dashboard.html', NULL, NULL,
    pg_catalog.jsonb_build_object(
      'amount', NEW.amount, 'currency', 'HTG', 'status', NEW.status,
      'payment_method', NEW.method, 'payment_reference', NEW.payment_reference
    ),
    'affiliate:payout:' || NEW.id::text || ':' || NEW.status,
    false
  );
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_affiliate_payout_status()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trigger_affiliate_payout_status_push ON public.payout_requests;
CREATE TRIGGER trigger_affiliate_payout_status_push
AFTER INSERT OR UPDATE OF status ON public.payout_requests
FOR EACH ROW EXECUTE FUNCTION public.notify_affiliate_payout_status();

CREATE OR REPLACE FUNCTION public.notify_affiliate_commission_available()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  entry_row public.ledger_entries%ROWTYPE;
  affiliate_user uuid;
BEGIN
  IF NEW.status IS DISTINCT FROM 'available' THEN
    RETURN NEW;
  END IF;

  SELECT * INTO entry_row
  FROM public.ledger_entries
  WHERE id = NEW.ledger_entry_id
    AND account_type = 'affiliate'
    AND entry_type IN ('affiliate_commission', 'vendor_referral_commission');
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  SELECT user_id INTO affiliate_user
  FROM public.affiliates
  WHERE id = entry_row.account_id;
  IF affiliate_user IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM public.create_boutique_notification(
    affiliate_user, NULL, 'affiliate', 'affiliate_commission_available',
    'Komisyon afilye ou disponib',
    'Komisyon ' || entry_row.amount::text ||
      ' HTG la disponib kounye a nan balans afilye ou.',
    '/affiliate-dashboard.html', entry_row.order_id, NULL,
    pg_catalog.jsonb_build_object(
      'amount', entry_row.amount, 'currency', 'HTG',
      'entry_type', entry_row.entry_type, 'status', NEW.status
    ),
    'affiliate:commission:available:' || entry_row.id::text,
    false
  );
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_affiliate_commission_available()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trigger_affiliate_commission_available_push ON public.ledger_entry_events;
CREATE TRIGGER trigger_affiliate_commission_available_push
AFTER INSERT ON public.ledger_entry_events
FOR EACH ROW EXECUTE FUNCTION public.notify_affiliate_commission_available();

COMMIT;
