-- Enable privacy-conscious page-view tracking and restrict analytics to admins.
CREATE TABLE IF NOT EXISTS public.site_traffic (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  date timestamptz NOT NULL DEFAULT now(),
  page text NOT NULL,
  visit_count integer NOT NULL DEFAULT 1,
  visitor_id uuid,
  seller_id uuid REFERENCES public.profiles(id)
);

ALTER TABLE public.site_traffic
  ADD COLUMN IF NOT EXISTS visitor_id uuid;

CREATE INDEX IF NOT EXISTS idx_site_traffic_date_visitor
  ON public.site_traffic(date, visitor_id);

ALTER TABLE public.site_traffic ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.site_traffic TO authenticated;
REVOKE ALL ON public.site_traffic FROM anon;

CREATE OR REPLACE FUNCTION public.is_boutique_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = 'off'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'admin'
  );
$$;

ALTER FUNCTION public.is_boutique_admin() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.is_boutique_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_boutique_admin() TO authenticated;

DROP POLICY IF EXISTS "Admins can view site traffic" ON public.site_traffic;
CREATE POLICY "Admins can view site traffic" ON public.site_traffic
  FOR SELECT TO authenticated
  USING (public.is_boutique_admin());

CREATE OR REPLACE FUNCTION public.get_site_traffic_summary(p_days integer DEFAULT 30)
RETURNS TABLE (
  traffic_day date,
  unique_visitors bigint,
  page_views bigint,
  top_page text,
  top_page_views bigint,
  period_unique_visitors bigint
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_days IS NULL OR p_days < 1 OR p_days > 90 THEN
    RAISE EXCEPTION 'p_days must be between 1 and 90';
  END IF;

  RETURN QUERY
  WITH recent AS (
    SELECT
      (traffic.date AT TIME ZONE 'America/Port-au-Prince')::date AS traffic_day,
      traffic.page,
      traffic.visit_count,
      traffic.visitor_id
    FROM public.site_traffic AS traffic
    WHERE traffic.date >= (
      ((now() AT TIME ZONE 'America/Port-au-Prince')::date - (p_days - 1))::timestamp
      AT TIME ZONE 'America/Port-au-Prince'
    )
  ),
  daily AS (
    SELECT
      recent.traffic_day,
      count(DISTINCT recent.visitor_id)::bigint AS unique_visitors,
      coalesce(sum(recent.visit_count), 0)::bigint AS page_views
    FROM recent
    GROUP BY recent.traffic_day
  ),
  page_daily AS (
    SELECT
      recent.traffic_day,
      recent.page,
      coalesce(sum(recent.visit_count), 0)::bigint AS page_views
    FROM recent
    GROUP BY recent.traffic_day, recent.page
  ),
  top_pages AS (
    SELECT DISTINCT ON (page_daily.traffic_day)
      page_daily.traffic_day,
      page_daily.page,
      page_daily.page_views
    FROM page_daily
    ORDER BY page_daily.traffic_day, page_daily.page_views DESC, page_daily.page
  ),
  period_total AS (
    SELECT count(DISTINCT recent.visitor_id)::bigint AS unique_visitors
    FROM recent
  )
  SELECT
    daily.traffic_day,
    daily.unique_visitors,
    daily.page_views,
    top_pages.page,
    top_pages.page_views,
    period_total.unique_visitors
  FROM daily
  LEFT JOIN top_pages USING (traffic_day)
  CROSS JOIN period_total
  ORDER BY daily.traffic_day DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_site_traffic_summary(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_site_traffic_summary(integer) TO authenticated;
