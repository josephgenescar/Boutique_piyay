BEGIN;

DO $$
BEGIN
  IF to_regclass('public.user_products') IS NULL
    OR NOT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'user_products'
        AND column_name = 'category'
    ) THEN
    RAISE EXCEPTION
      'Expected public.user_products.category to exist before renaming the Fleurs category.';
  END IF;
END;
$$;

UPDATE public.user_products
SET category = 'parfum'
WHERE lower(btrim(category)) = 'fleurs';

COMMIT;
