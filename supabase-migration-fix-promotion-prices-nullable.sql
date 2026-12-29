-- Paid homepage placements do not change a product's sale price.
-- Keep these legacy display fields nullable so promotion rows can be created
-- without overwriting or inventing product prices.
BEGIN;

ALTER TABLE public.product_promotions
  ALTER COLUMN original_price DROP NOT NULL,
  ALTER COLUMN promotional_price DROP NOT NULL;

COMMIT;
