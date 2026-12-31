-- Allow admin-sponsored free placements and seller-paid Tranzak placements.
-- This only replaces the amount constraint; it does not update promotion rows.
BEGIN;

DO $$
BEGIN
  IF pg_catalog.to_regclass('public.product_promotions') IS NULL THEN
    RAISE EXCEPTION 'public.product_promotions does not exist; no changes were made.';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'product_promotions'
      AND column_name IN ('payment_provider', 'expected_amount')
    GROUP BY table_schema, table_name
    HAVING count(*) = 2
  ) THEN
    RAISE EXCEPTION 'Required promotion columns are missing; no changes were made.';
  END IF;
END;
$$;

ALTER TABLE public.product_promotions
  DROP CONSTRAINT IF EXISTS product_promotions_expected_amount_check;

ALTER TABLE public.product_promotions
  ADD CONSTRAINT product_promotions_expected_amount_check
  CHECK (
    (payment_provider = 'admin' AND expected_amount = 0)
    OR (
      payment_provider IN ('moncash', '4poch', 'tranzak')
      AND expected_amount = 500
    )
  ) NOT VALID;

COMMIT;
