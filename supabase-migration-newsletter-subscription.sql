CREATE TABLE IF NOT EXISTS public.newsletter_signup_limits (
  key_hash text PRIMARY KEY CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS newsletter_signup_limits_updated_at_idx
  ON public.newsletter_signup_limits(updated_at);

ALTER TABLE public.newsletter_signup_limits ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.newsletter_subscriptions (
  email text PRIMARY KEY CHECK (email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  user_id uuid UNIQUE REFERENCES public.profiles(id) ON DELETE SET NULL,
  role text,
  full_name text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'confirmed', 'unsubscribed')),
  confirmed_at timestamptz,
  unsubscribed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS newsletter_subscriptions_user_id_idx
  ON public.newsletter_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS newsletter_subscriptions_status_idx
  ON public.newsletter_subscriptions(status);

ALTER TABLE public.newsletter_subscriptions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.newsletter_subscriptions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.newsletter_subscriptions TO service_role;

CREATE OR REPLACE FUNCTION public.consume_newsletter_signup_limit(p_key_hash text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  current_attempts integer;
BEGIN
  IF p_key_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid newsletter rate-limit key';
  END IF;

  INSERT INTO public.newsletter_signup_limits(key_hash, attempts, window_started_at, updated_at)
  VALUES (p_key_hash, 1, clock_timestamp(), clock_timestamp())
  ON CONFLICT (key_hash) DO UPDATE
  SET attempts = CASE
        WHEN clock_timestamp() - public.newsletter_signup_limits.window_started_at >= interval '1 hour' THEN 1
        ELSE public.newsletter_signup_limits.attempts + 1
      END,
      window_started_at = CASE
        WHEN clock_timestamp() - public.newsletter_signup_limits.window_started_at >= interval '1 hour' THEN clock_timestamp()
        ELSE public.newsletter_signup_limits.window_started_at
      END,
      updated_at = clock_timestamp()
  RETURNING attempts INTO current_attempts;

  RETURN current_attempts <= 5;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_newsletter_signup_limit(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_newsletter_signup_limit(text) TO service_role;
