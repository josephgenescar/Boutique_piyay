ALTER TABLE public.user_products
  ADD COLUMN IF NOT EXISTS stock integer;

UPDATE public.user_products
SET stock = 1
WHERE stock IS NULL;

ALTER TABLE public.user_products
  ALTER COLUMN stock SET DEFAULT 1,
  ALTER COLUMN stock SET NOT NULL;
