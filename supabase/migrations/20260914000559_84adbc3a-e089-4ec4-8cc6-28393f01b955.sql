-- =========================================================
-- 1. Storage: centralized, atomic rate limit counters
-- =========================================================
CREATE TABLE IF NOT EXISTS public.rate_limit_counters (
  bucket_key text PRIMARY KEY,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  window_seconds integer NOT NULL,
  hits integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Only service_role / SECURITY DEFINER helpers may touch it.
REVOKE ALL ON public.rate_limit_counters FROM anon, authenticated;
GRANT ALL ON public.rate_limit_counters TO service_role;
ALTER TABLE public.rate_limit_counters ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='rate_limit_counters' AND policyname='rate_limit_counters_service_role_only') THEN
    CREATE POLICY "rate_limit_counters_service_role_only"
      ON public.rate_limit_counters FOR ALL TO service_role
      USING (true) WITH CHECK (true);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS rate_limit_counters_expires_at_idx
  ON public.rate_limit_counters (expires_at);

-- =========================================================
-- 2. Helpers
-- =========================================================

-- Trusted client IP.
-- Environment note: this project sits behind Supabase's edge (Cloudflare),
-- which OVERWRITES `cf-connecting-ip` with the real peer address, so it is the
-- authoritative source. `x-forwarded-for` is only a fallback and its first hop
-- can be forged by the caller, therefore it is never preferred.
CREATE OR REPLACE FUNCTION public.request_client_ip()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  h jsonb;
  ip text;
BEGIN
  BEGIN
    h := nullif(current_setting('request.headers', true), '')::jsonb;
  EXCEPTION WHEN others THEN
    h := NULL;
  END;
  IF h IS NULL THEN
    RETURN 'unknown';
  END IF;
  ip := nullif(trim(coalesce(h->>'cf-connecting-ip', h->>'x-real-ip', split_part(coalesce(h->>'x-forwarded-for',''), ',', 1))), '');
  RETURN coalesce(ip, 'unknown');
END;
$$;

REVOKE ALL ON FUNCTION public.request_client_ip() FROM PUBLIC, anon, authenticated;

-- Atomic counter increment. Single INSERT .. ON CONFLICT DO UPDATE takes a row
-- lock, so concurrent callers serialize on the same bucket and cannot exceed
-- the limit. Identifiers are hashed (sha256) — no raw token/e-mail is stored.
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
BEGIN
  IF _limit IS NULL OR _limit <= 0 OR _window_seconds IS NULL OR _window_seconds <= 0 THEN
    RETURN jsonb_build_object('allowed', true, 'remaining', NULL, 'retry_after', 0);
  END IF;

  k := _scope || ':' || encode(sha256(convert_to(coalesce(_identifier, 'unknown'), 'UTF8')), 'hex');

  INSERT INTO public.rate_limit_counters AS rl
    (bucket_key, window_started_at, window_seconds, hits, expires_at)
  VALUES
    (k, now(), _window_seconds, 1, now() + make_interval(secs => _window_seconds))
  ON CONFLICT (bucket_key) DO UPDATE SET
    hits = CASE WHEN rl.expires_at <= now() THEN 1 ELSE rl.hits + 1 END,
    window_started_at = CASE WHEN rl.expires_at <= now() THEN now() ELSE rl.window_started_at END,
    expires_at = CASE WHEN rl.expires_at <= now() THEN now() + make_interval(secs => _window_seconds) ELSE rl.expires_at END,
    window_seconds = _window_seconds,
    updated_at = now()
  RETURNING rl.hits, rl.expires_at INTO cur_hits, cur_expires;

  -- Opportunistic cleanup (cheap, indexed, rarely triggered).
  IF random() < 0.01 THEN
    DELETE FROM public.rate_limit_counters
    WHERE bucket_key IN (
      SELECT bucket_key FROM public.rate_limit_counters
      WHERE expires_at <= now() - interval '1 hour'
      LIMIT 200
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', cur_hits <= _limit,
    'limit', _limit,
    'remaining', greatest(_limit - cur_hits, 0),
    'retry_after', greatest(ceil(extract(epoch FROM (cur_expires - now())))::int, 1)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rate_limit_hit(text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rate_limit_hit(text, text, integer, integer) TO service_role;

-- Raises a PostgREST-mapped 429 (with Retry-After) when the bucket is over the
-- limit. Message is generic: never reveals whether an e-mail/token/record exists.
CREATE OR REPLACE FUNCTION public.enforce_rate_limit(
  _scope text,
  _identifier text,
  _limit integer,
  _window_seconds integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  r jsonb;
  ra integer;
BEGIN
  r := public.rate_limit_hit(_scope, _identifier, _limit, _window_seconds);
  IF NOT (r->>'allowed')::boolean THEN
    ra := (r->>'retry_after')::int;
    RAISE sqlstate 'PGRST' USING
      message = json_build_object(
        'code', '429',
        'message', 'Muitas tentativas. Tente novamente mais tarde.',
        'details', NULL,
        'hint', NULL
      )::text,
      detail = json_build_object(
        'status', 429,
        'headers', json_build_object('Retry-After', ra::text)
      )::text;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_rate_limit(text, text, integer, integer) FROM PUBLIC, anon, authenticated;

-- Scheduled cleanup
CREATE OR REPLACE FUNCTION public.cleanup_rate_limit_counters()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE n integer;
BEGIN
  DELETE FROM public.rate_limit_counters WHERE expires_at <= now() - interval '1 hour';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_rate_limit_counters() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_rate_limit_counters() TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule('cleanup-rate-limit-counters')
      WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cleanup-rate-limit-counters');
    PERFORM cron.schedule('cleanup-rate-limit-counters', '7 * * * *', $c$SELECT public.cleanup_rate_limit_counters();$c$);
  END IF;
END $$;

-- =========================================================
-- 3. Guard public RPC entry points (bodies preserved as *__inner)
-- =========================================================

-- ---- pre-registration: read by token -------------------------------------
ALTER FUNCTION public.get_pre_registration_by_token(text) RENAME TO get_pre_registration_by_token__inner;
REVOKE ALL ON FUNCTION public.get_pre_registration_by_token__inner(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_pre_registration_by_token(_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  PERFORM public.enforce_rate_limit('prereg_read_ip', public.request_client_ip(), 60, 900);
  PERFORM public.enforce_rate_limit('prereg_read_token', coalesce(_token, ''), 30, 900);
  RETURN public.get_pre_registration_by_token__inner(_token);
END;
$$;
GRANT EXECUTE ON FUNCTION public.get_pre_registration_by_token(text) TO anon, authenticated;

-- ---- pre-registration: submit --------------------------------------------
ALTER FUNCTION public.submit_pre_registration(text, jsonb) RENAME TO submit_pre_registration__inner;
REVOKE ALL ON FUNCTION public.submit_pre_registration__inner(text, jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.submit_pre_registration(_token text, _data jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  PERFORM public.enforce_rate_limit('prereg_submit_token', coalesce(_token, ''), 5, 900);
  PERFORM public.enforce_rate_limit('prereg_submit_ip', public.request_client_ip(), 10, 900);
  RETURN public.submit_pre_registration__inner(_token, _data);
END;
$$;
GRANT EXECUTE ON FUNCTION public.submit_pre_registration(text, jsonb) TO anon, authenticated;

-- ---- public booking: read queries ----------------------------------------
ALTER FUNCTION public.get_public_specialties(uuid) RENAME TO get_public_specialties__inner;
REVOKE ALL ON FUNCTION public.get_public_specialties__inner(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_public_specialties(_clinic_id uuid)
RETURNS TABLE(id uuid, name text, color text, description text, slug text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  PERFORM public.enforce_rate_limit('booking_read_all', public.request_client_ip(), 300, 60);
  PERFORM public.enforce_rate_limit('booking_read_specialties', public.request_client_ip() || '|' || coalesce(_clinic_id::text, ''), 60, 60);
  RETURN QUERY SELECT * FROM public.get_public_specialties__inner(_clinic_id);
END;
$$;
GRANT EXECUTE ON FUNCTION public.get_public_specialties(uuid) TO anon, authenticated;

ALTER FUNCTION public.get_public_professionals(uuid, uuid) RENAME TO get_public_professionals__inner;
REVOKE ALL ON FUNCTION public.get_public_professionals__inner(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_public_professionals(_clinic_id uuid, _specialty_id uuid DEFAULT NULL::uuid)
RETURNS TABLE(id uuid, full_name text, avatar_url text, registration_number text, color text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  PERFORM public.enforce_rate_limit('booking_read_all', public.request_client_ip(), 300, 60);
  PERFORM public.enforce_rate_limit('booking_read_professionals', public.request_client_ip() || '|' || coalesce(_clinic_id::text, ''), 60, 60);
  RETURN QUERY SELECT * FROM public.get_public_professionals__inner(_clinic_id, _specialty_id);
END;
$$;
GRANT EXECUTE ON FUNCTION public.get_public_professionals(uuid, uuid) TO anon, authenticated;

ALTER FUNCTION public.get_public_procedures(uuid, uuid, uuid) RENAME TO get_public_procedures__inner;
REVOKE ALL ON FUNCTION public.get_public_procedures__inner(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_public_procedures(_clinic_id uuid, _specialty_id uuid DEFAULT NULL::uuid, _professional_id uuid DEFAULT NULL::uuid)
RETURNS TABLE(id uuid, clinic_id uuid, specialty_id uuid, name text, description text, duration_minutes integer, price numeric, is_active boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  PERFORM public.enforce_rate_limit('booking_read_all', public.request_client_ip(), 300, 60);
  PERFORM public.enforce_rate_limit('booking_read_procedures', public.request_client_ip() || '|' || coalesce(_clinic_id::text, ''), 90, 60);
  RETURN QUERY SELECT * FROM public.get_public_procedures__inner(_clinic_id, _specialty_id, _professional_id);
END;
$$;
GRANT EXECUTE ON FUNCTION public.get_public_procedures(uuid, uuid, uuid) TO anon, authenticated;

ALTER FUNCTION public.get_public_effective_schedule(uuid, uuid) RENAME TO get_public_effective_schedule__inner;
REVOKE ALL ON FUNCTION public.get_public_effective_schedule__inner(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_public_effective_schedule(_clinic_id uuid, _professional_id uuid)
RETURNS TABLE(working_days jsonb, default_duration_minutes integer, source text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  PERFORM public.enforce_rate_limit('booking_read_all', public.request_client_ip(), 300, 60);
  PERFORM public.enforce_rate_limit('booking_read_schedule', public.request_client_ip() || '|' || coalesce(_clinic_id::text, ''), 90, 60);
  RETURN QUERY SELECT * FROM public.get_public_effective_schedule__inner(_clinic_id, _professional_id);
END;
$$;
GRANT EXECUTE ON FUNCTION public.get_public_effective_schedule(uuid, uuid) TO anon, authenticated;

ALTER FUNCTION public.get_booked_slots(uuid, uuid, date, date) RENAME TO get_booked_slots__inner;
REVOKE ALL ON FUNCTION public.get_booked_slots__inner(uuid, uuid, date, date) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_booked_slots(_clinic_id uuid, _professional_id uuid, _date_start date, _date_end date)
RETURNS TABLE(scheduled_date date, start_time time without time zone, end_time time without time zone)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    PERFORM public.enforce_rate_limit('booking_read_all', public.request_client_ip(), 300, 60);
    PERFORM public.enforce_rate_limit('booking_read_slots', public.request_client_ip() || '|' || coalesce(_clinic_id::text, ''), 120, 60);
  END IF;
  RETURN QUERY SELECT * FROM public.get_booked_slots__inner(_clinic_id, _professional_id, _date_start, _date_end);
END;
$$;
GRANT EXECUTE ON FUNCTION public.get_booked_slots(uuid, uuid, date, date) TO anon, authenticated;

ALTER FUNCTION public.check_slot_available(uuid, uuid, date, time without time zone, time without time zone) RENAME TO check_slot_available__inner;
REVOKE ALL ON FUNCTION public.check_slot_available__inner(uuid, uuid, date, time without time zone, time without time zone) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.check_slot_available(_clinic_id uuid, _professional_id uuid, _scheduled_date date, _start_time time without time zone, _end_time time without time zone)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    PERFORM public.enforce_rate_limit('booking_read_all', public.request_client_ip(), 300, 60);
    PERFORM public.enforce_rate_limit('booking_slot_check', public.request_client_ip() || '|' || coalesce(_clinic_id::text, ''), 60, 60);
  END IF;
  RETURN public.check_slot_available__inner(_clinic_id, _professional_id, _scheduled_date, _start_time, _end_time);
END;
$$;
GRANT EXECUTE ON FUNCTION public.check_slot_available(uuid, uuid, date, time without time zone, time without time zone) TO anon, authenticated;

-- ---- public booking: final patient creation ------------------------------
ALTER FUNCTION public.find_or_create_public_patient(uuid, text, text, text, text, date) RENAME TO find_or_create_public_patient__inner;
REVOKE ALL ON FUNCTION public.find_or_create_public_patient__inner(uuid, text, text, text, text, date) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.find_or_create_public_patient(_clinic_id uuid, _full_name text, _phone text, _email text DEFAULT NULL::text, _cpf text DEFAULT NULL::text, _birth_date date DEFAULT NULL::date)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  -- Authenticated staff of the clinic keep the normal (unlimited) flow.
  IF auth.uid() IS NULL THEN
    PERFORM public.enforce_rate_limit('booking_patient_ip', public.request_client_ip(), 5, 900);
    PERFORM public.enforce_rate_limit('booking_patient_clinic_ip', public.request_client_ip() || '|' || coalesce(_clinic_id::text, ''), 5, 900);
  END IF;
  RETURN public.find_or_create_public_patient__inner(_clinic_id, _full_name, _phone, _email, _cpf, _birth_date);
END;
$$;
GRANT EXECUTE ON FUNCTION public.find_or_create_public_patient(uuid, text, text, text, text, date) TO anon, authenticated;

-- ---- public document validation ------------------------------------------
ALTER FUNCTION public.validate_clinical_document(text) RENAME TO validate_clinical_document__inner;
REVOKE ALL ON FUNCTION public.validate_clinical_document__inner(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.validate_clinical_document(p_code text)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  PERFORM public.enforce_rate_limit('doc_validate_ip', public.request_client_ip(), 30, 900);
  RETURN public.validate_clinical_document__inner(p_code);
END;
$$;
GRANT EXECUTE ON FUNCTION public.validate_clinical_document(text) TO anon, authenticated;

-- ---- teleconsultation by token -------------------------------------------
ALTER FUNCTION public.get_teleconsulta_by_token(text) RENAME TO get_teleconsulta_by_token__inner;
REVOKE ALL ON FUNCTION public.get_teleconsulta_by_token__inner(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_teleconsulta_by_token(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  -- Waiting-room polling runs every few seconds, hence the generous window.
  PERFORM public.enforce_rate_limit('tele_read_ip', public.request_client_ip(), 900, 900);
  PERFORM public.enforce_rate_limit('tele_read_token', coalesce(trim(p_token), ''), 600, 900);
  RETURN public.get_teleconsulta_by_token__inner(p_token);
END;
$$;
GRANT EXECUTE ON FUNCTION public.get_teleconsulta_by_token(text) TO anon, authenticated;

ALTER FUNCTION public.log_teleconsulta_event_by_token(text, text, jsonb) RENAME TO log_teleconsulta_event_by_token__inner;
REVOKE ALL ON FUNCTION public.log_teleconsulta_event_by_token__inner(text, text, jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.log_teleconsulta_event_by_token(p_token text, p_event_type text, p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  PERFORM public.enforce_rate_limit('tele_event_token', coalesce(trim(p_token), ''), 300, 900);
  PERFORM public.enforce_rate_limit('tele_event_ip', public.request_client_ip(), 400, 900);
  RETURN public.log_teleconsulta_event_by_token__inner(p_token, p_event_type, p_payload);
END;
$$;
GRANT EXECUTE ON FUNCTION public.log_teleconsulta_event_by_token(text, text, jsonb) TO anon, authenticated;

ALTER FUNCTION public.complete_teleconsulta_precheck_by_token(text, boolean, boolean, boolean, boolean, boolean, text) RENAME TO complete_teleconsulta_precheck_by_token__inner;
REVOKE ALL ON FUNCTION public.complete_teleconsulta_precheck_by_token__inner(text, boolean, boolean, boolean, boolean, boolean, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.complete_teleconsulta_precheck_by_token(p_token text, p_identification_confirmed boolean, p_consent_accepted boolean, p_camera_ok boolean, p_microphone_ok boolean, p_connection_ok boolean, p_notes text DEFAULT NULL::text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  PERFORM public.enforce_rate_limit('tele_precheck_token', coalesce(trim(p_token), ''), 20, 900);
  PERFORM public.enforce_rate_limit('tele_precheck_ip', public.request_client_ip(), 30, 900);
  RETURN public.complete_teleconsulta_precheck_by_token__inner(p_token, p_identification_confirmed, p_consent_accepted, p_camera_ok, p_microphone_ok, p_connection_ok, p_notes);
END;
$$;
GRANT EXECUTE ON FUNCTION public.complete_teleconsulta_precheck_by_token(text, boolean, boolean, boolean, boolean, boolean, text) TO anon, authenticated;