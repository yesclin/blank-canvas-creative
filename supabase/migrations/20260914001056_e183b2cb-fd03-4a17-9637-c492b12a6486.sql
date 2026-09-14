CREATE OR REPLACE FUNCTION public.rate_limit_hit(
  _scope text,
  _identifier text,
  _limit integer,
  _window_seconds integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  k text;
  cur_hits integer;
  cur_expires timestamptz;
  ts timestamptz := clock_timestamp();
BEGIN
  IF _limit IS NULL OR _limit <= 0 OR _window_seconds IS NULL OR _window_seconds <= 0 THEN
    RETURN jsonb_build_object('allowed', true, 'remaining', NULL, 'retry_after', 0);
  END IF;

  k := _scope || ':' || encode(sha256(convert_to(coalesce(_identifier, 'unknown'), 'UTF8')), 'hex');

  INSERT INTO public.rate_limit_counters AS rl
    (bucket_key, window_started_at, window_seconds, hits, expires_at)
  VALUES
    (k, ts, _window_seconds, 1, ts + make_interval(secs => _window_seconds))
  ON CONFLICT (bucket_key) DO UPDATE SET
    hits = CASE WHEN rl.expires_at <= ts THEN 1 ELSE rl.hits + 1 END,
    window_started_at = CASE WHEN rl.expires_at <= ts THEN ts ELSE rl.window_started_at END,
    expires_at = CASE WHEN rl.expires_at <= ts THEN ts + make_interval(secs => _window_seconds) ELSE rl.expires_at END,
    window_seconds = _window_seconds,
    updated_at = ts
  RETURNING rl.hits, rl.expires_at INTO cur_hits, cur_expires;

  IF random() < 0.01 THEN
    DELETE FROM public.rate_limit_counters
    WHERE bucket_key IN (
      SELECT bucket_key FROM public.rate_limit_counters
      WHERE expires_at <= clock_timestamp() - interval '1 hour'
      LIMIT 200
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', cur_hits <= _limit,
    'limit', _limit,
    'remaining', greatest(_limit - cur_hits, 0),
    'retry_after', greatest(ceil(extract(epoch FROM (cur_expires - clock_timestamp())))::int, 1)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cleanup_rate_limit_counters()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE n integer;
BEGIN
  DELETE FROM public.rate_limit_counters WHERE expires_at <= clock_timestamp() - interval '1 hour';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

REVOKE ALL ON FUNCTION public.rate_limit_hit(text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rate_limit_hit(text, text, integer, integer) TO service_role;
REVOKE ALL ON FUNCTION public.cleanup_rate_limit_counters() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_rate_limit_counters() TO service_role;