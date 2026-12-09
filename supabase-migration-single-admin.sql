-- Run once in Supabase SQL Editor to prevent a second admin profile.
BEGIN;

DO $$
DECLARE
  current_admin_count integer;
BEGIN
  SELECT count(*) INTO current_admin_count
  FROM public.profiles
  WHERE role = 'admin';

  IF current_admin_count > 1 THEN
    RAISE EXCEPTION
      'Single-admin protection was not applied: % admin profiles already exist. No profiles were changed.',
      current_admin_count
      USING HINT = 'Keep the intended admin account and change other admin profiles to a non-admin role, then run this migration again.';
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_single_admin
  ON public.profiles(role)
  WHERE role = 'admin';

COMMIT;
