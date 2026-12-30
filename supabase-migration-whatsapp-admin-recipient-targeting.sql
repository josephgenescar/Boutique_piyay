BEGIN;

ALTER TABLE public.whatsapp_notification_settings
  ALTER COLUMN categories SET DEFAULT '{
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
  }'::jsonb;

UPDATE public.whatsapp_notification_settings
SET categories = COALESCE(categories, '{}'::jsonb) || jsonb_build_object(
  'affiliate_account', COALESCE(categories -> 'affiliate_account', 'false'::jsonb),
  'affiliate_commission', COALESCE(categories -> 'affiliate_commission', 'false'::jsonb),
  'affiliate_payout', COALESCE(categories -> 'affiliate_payout', 'false'::jsonb)
)
WHERE id IS TRUE;

COMMIT;
