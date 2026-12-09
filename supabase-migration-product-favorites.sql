CREATE TABLE IF NOT EXISTS public.product_favorites (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.user_products(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_id)
);

ALTER TABLE public.product_favorites ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, DELETE ON public.product_favorites TO authenticated;

DROP POLICY IF EXISTS "Users can view their own product favorites" ON public.product_favorites;
CREATE POLICY "Users can view their own product favorites"
  ON public.product_favorites
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can add their own product favorites" ON public.product_favorites;
CREATE POLICY "Users can add their own product favorites"
  ON public.product_favorites
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can remove their own product favorites" ON public.product_favorites;
CREATE POLICY "Users can remove their own product favorites"
  ON public.product_favorites
  FOR DELETE TO authenticated
  USING (auth.uid() = user_id);
