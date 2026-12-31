-- Remove the obsolete profile-creation trigger.
-- handle_boutique_signup() already creates the complete profile and registration records.
BEGIN;

DO $$
BEGIN
  IF pg_catalog.to_regprocedure('public.handle_boutique_signup()') IS NULL THEN
    RAISE EXCEPTION 'The Boutique Piyay signup handler is missing; no trigger was changed.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger AS trigger_row
    JOIN pg_catalog.pg_class AS relation_row
      ON relation_row.oid = trigger_row.tgrelid
    JOIN pg_catalog.pg_namespace AS namespace_row
      ON namespace_row.oid = relation_row.relnamespace
    JOIN pg_catalog.pg_proc AS function_row
      ON function_row.oid = trigger_row.tgfoid
    WHERE namespace_row.nspname = 'auth'
      AND relation_row.relname = 'users'
      AND trigger_row.tgname = 'zzzzzzzzzzzzzz_boutique_signup_role_guard'
      AND function_row.proname = 'handle_boutique_signup'
      AND NOT trigger_row.tgisinternal
  ) THEN
    RAISE EXCEPTION 'The expected Boutique Piyay signup trigger is missing; no trigger was changed.';
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;

COMMIT;
