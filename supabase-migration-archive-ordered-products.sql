BEGIN;

ALTER TABLE public.user_products
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_user_products_seller_archived
  ON public.user_products(seller_id, archived_at);

COMMIT;
