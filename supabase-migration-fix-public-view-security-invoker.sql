-- Make the two public catalog views use the calling user's permissions.
-- This changes view security options only; it does not modify table data.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS relation
    JOIN pg_catalog.pg_namespace AS ns
      ON ns.oid = relation.relnamespace
    WHERE ns.nspname = 'public'
      AND relation.relname = 'marketplace_public_products'
      AND relation.relkind = 'v'
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS relation
    JOIN pg_catalog.pg_namespace AS ns
      ON ns.oid = relation.relnamespace
    WHERE ns.nspname = 'public'
      AND relation.relname = 'active_paid_promotional_products'
      AND relation.relkind = 'v'
  ) THEN
    RAISE EXCEPTION 'Both public catalog views must exist as ordinary views; no changes were made.';
  END IF;
END;
$$;

ALTER VIEW public.marketplace_public_products
  SET (security_invoker = true);
ALTER VIEW public.active_paid_promotional_products
  SET (security_invoker = true);

COMMIT;
