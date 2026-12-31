BEGIN;

ALTER TABLE public.vendor_registration_payments
  ADD COLUMN IF NOT EXISTS payment_provider text NOT NULL DEFAULT 'moncash';
ALTER TABLE public.vendor_registration_payments
  ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'moncash';

ALTER TABLE public.vendor_registration_payments
  DROP CONSTRAINT IF EXISTS vendor_registration_payments_payment_provider_check;
ALTER TABLE public.vendor_registration_payments
  ADD CONSTRAINT vendor_registration_payments_payment_provider_check
  CHECK (payment_provider IN ('moncash', 'tranzak'));
ALTER TABLE public.vendor_registration_payments
  DROP CONSTRAINT IF EXISTS vendor_registration_payments_payment_method_check;
ALTER TABLE public.vendor_registration_payments
  ADD CONSTRAINT vendor_registration_payments_payment_method_check
  CHECK (payment_method IN ('moncash', 'natcash'));

ALTER TABLE public.vendor_subscription_payments
  ADD COLUMN IF NOT EXISTS payment_provider text NOT NULL DEFAULT 'moncash';
ALTER TABLE public.vendor_subscription_payments
  ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'moncash';

ALTER TABLE public.vendor_subscription_payments
  DROP CONSTRAINT IF EXISTS vendor_subscription_payments_payment_provider_check;
ALTER TABLE public.vendor_subscription_payments
  ADD CONSTRAINT vendor_subscription_payments_payment_provider_check
  CHECK (payment_provider IN ('moncash', 'tranzak'));
ALTER TABLE public.vendor_subscription_payments
  DROP CONSTRAINT IF EXISTS vendor_subscription_payments_payment_method_check;
ALTER TABLE public.vendor_subscription_payments
  ADD CONSTRAINT vendor_subscription_payments_payment_method_check
  CHECK (payment_method IN ('moncash', 'natcash'));

COMMIT;
