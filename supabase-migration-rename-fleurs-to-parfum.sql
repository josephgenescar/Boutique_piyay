BEGIN;

DO $$
DECLARE
  category_check_expression text;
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

  SELECT pg_get_expr(constraint_row.conbin, constraint_row.conrelid)
  INTO category_check_expression
  FROM pg_constraint AS constraint_row
  WHERE constraint_row.conrelid = 'public.user_products'::regclass
    AND constraint_row.conname = 'user_products_category_check'
    AND constraint_row.contype = 'c';
  IF category_check_expression IS NULL THEN
    RAISE EXCEPTION
      'Expected user_products_category_check; could not add the Parfum category safely.';
  END IF;

  category_check_expression := regexp_replace(
    category_check_expression,
    '''fleurs''',
    '''parfum''',
    'gi'
  );
  IF position('''parfum''' IN category_check_expression) = 0 THEN
    category_check_expression := format(
      '(%s) OR category = %L',
      category_check_expression,
      'parfum'
    );
  END IF;

  EXECUTE 'ALTER TABLE public.user_products DROP CONSTRAINT user_products_category_check';
  EXECUTE format(
    'ALTER TABLE public.user_products ADD CONSTRAINT user_products_category_check CHECK (%s)',
    category_check_expression
  );

  UPDATE public.user_products
  SET category = 'parfum'
  WHERE lower(btrim(category)) = 'fleurs';
END;
$$;

COMMIT;
