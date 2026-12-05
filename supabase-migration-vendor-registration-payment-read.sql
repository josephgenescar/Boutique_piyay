BEGIN;

ALTER TABLE public.vendor_registration_payments ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.vendor_registration_payments FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.vendor_registration_payments TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.vendor_registration_payments TO service_role;

DROP POLICY IF EXISTS "Admins can view vendor registration payments"
  ON public.vendor_registration_payments;
CREATE POLICY "Admins can view vendor registration payments"
  ON public.vendor_registration_payments
  FOR SELECT
  TO authenticated
  USING (public.is_boutique_admin());

GRANT EXECUTE ON FUNCTION public.is_boutique_admin() TO authenticated;

COMMIT;
