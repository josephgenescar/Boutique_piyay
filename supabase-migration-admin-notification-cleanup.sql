BEGIN;

CREATE OR REPLACE FUNCTION public.delete_old_admin_notifications()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  deleted_count integer;
BEGIN
  IF NOT public.is_boutique_admin() THEN
    RAISE EXCEPTION 'Only administrators can delete old notifications'
      USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.admin_notifications
  WHERE created_at < now() - interval '30 days';

  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_old_admin_notifications() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_old_admin_notifications() TO authenticated;

COMMIT;
