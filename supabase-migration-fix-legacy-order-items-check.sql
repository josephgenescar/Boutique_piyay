-- Remove only the obsolete additive allocation check if it remains from an
-- older order_items schema. Refuse to alter any unrecognized constraint.
BEGIN;

DO $$
DECLARE
  constraint_definition text;
  normalized_definition text;
BEGIN
  SELECT pg_get_constraintdef(oid)
  INTO constraint_definition
  FROM pg_constraint
  WHERE conrelid = 'public.order_items'::regclass
    AND conname = 'order_items_check'
    AND contype = 'c';

  IF NOT FOUND THEN
    RAISE NOTICE 'No legacy order_items_check constraint found; no changes made.';
    RETURN;
  END IF;

  normalized_definition := regexp_replace(
    lower(constraint_definition),
    '[[:space:]()]',
    '',
    'g'
  );

  IF normalized_definition = ANY (ARRAY[
    'checkcommission_amount+supplier_net=line_total',
    'checkline_total=commission_amount+supplier_net',
    'checkcommission_amount+affiliate_amount+supplier_net=line_total',
    'checkline_total=commission_amount+affiliate_amount+supplier_net',
    'checkcommission_amount+affiliate_amount+supplier_net+payment_processing_fee=line_total',
    'checkline_total=commission_amount+affiliate_amount+supplier_net+payment_processing_fee'
  ]) THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_constraint
      WHERE conrelid = 'public.order_items'::regclass
        AND conname = 'order_items_fee_allocation_check'
        AND contype = 'c'
        AND pg_get_constraintdef(oid) ILIKE '%payment_processing_fee%'
    ) THEN
      RAISE EXCEPTION
        'The fee-aware order_items constraint is missing. Apply supabase-migration-tranzak-fee-transparency.sql first; no constraints were changed.';
    END IF;

    ALTER TABLE public.order_items DROP CONSTRAINT order_items_check;
    RAISE NOTICE 'Removed the obsolete additive order_items_check constraint.';
  ELSE
    RAISE EXCEPTION
      'Refusing to modify unrecognized public.order_items.order_items_check: %',
      constraint_definition;
  END IF;
END;
$$;

COMMIT;
