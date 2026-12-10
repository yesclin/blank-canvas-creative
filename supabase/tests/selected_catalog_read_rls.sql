-- Run as the database migration administrator. All fixtures and role changes
-- are rolled back by the inner exception block; failures abort the test.
DO $test$
DECLARE
  member_id uuid;
  clinic_a uuid;
  clinic_b uuid;
  specialty_a uuid;
  specialty_b uuid;
  scale_a uuid := gen_random_uuid();
  scale_b uuid := gen_random_uuid();
  system_scale uuid := gen_random_uuid();
  module_key text := 'rls-test-' || gen_random_uuid()::text;
  table_name text;
  actual bigint;
  expected bigint;
  baseline jsonb := '{}'::jsonb;
  enforcement boolean;
BEGIN
  BEGIN
    SELECT p.user_id, p.clinic_id, s.id INTO member_id, clinic_a, specialty_a
    FROM public.profiles p JOIN public.specialties s ON s.clinic_id = p.clinic_id
    WHERE NOT public.is_platform_admin(p.user_id) LIMIT 1;
    SELECT s.clinic_id, s.id INTO clinic_b, specialty_b
    FROM public.specialties s WHERE s.clinic_id <> clinic_a LIMIT 1;
    IF member_id IS NULL OR clinic_b IS NULL THEN
      RAISE EXCEPTION 'Test requires members and specialties in two clinics';
    END IF;

    INSERT INTO public.clinical_modules (key, name) VALUES (module_key, 'Security test fixture');
    INSERT INTO public.clinical_scales (id, clinic_id, name, is_system) VALUES
      (scale_a, clinic_a, 'Security test fixture A', false),
      (scale_b, clinic_b, 'Security test fixture B', false),
      (system_scale, NULL, 'Security test system fixture', true);
    INSERT INTO public.scale_specialties (scale_id, specialty_id) VALUES
      (scale_a, specialty_a), (scale_b, specialty_a),
      (system_scale, specialty_a), (system_scale, specialty_b);

    FOREACH table_name IN ARRAY ARRAY['prontuario_resource_catalog','clinical_modules','permission_templates','mfa_policy'] LOOP
      EXECUTE format('SELECT count(*) FROM public.%I', table_name) INTO expected;
      IF expected = 0 THEN RAISE EXCEPTION 'Empty fixture in %', table_name; END IF;
      baseline := baseline || jsonb_build_object(table_name, expected);
    END LOOP;
    enforcement := public.mfa_enforced_now();

    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', member_id, 'role', 'authenticated', 'aal', 'aal2')::text, true);
    PERFORM set_config('request.jwt.claim.sub', member_id::text, true);
    SET LOCAL ROLE authenticated;
    FOREACH table_name IN ARRAY ARRAY['prontuario_resource_catalog','clinical_modules','permission_templates','mfa_policy'] LOOP
      EXECUTE format('SELECT count(*) FROM public.%I', table_name) INTO actual;
      IF actual <> (baseline->>table_name)::bigint THEN RAISE EXCEPTION 'Member cannot read %', table_name; END IF;
    END LOOP;
    IF public.mfa_enforced_now() IS DISTINCT FROM enforcement THEN RAISE EXCEPTION 'MFA enforcement changed'; END IF;
    SELECT count(*) INTO actual FROM public.scale_specialties WHERE scale_id = scale_a AND specialty_id = specialty_a;
    IF actual <> 1 THEN RAISE EXCEPTION 'Own clinic scale hidden'; END IF;
    SELECT count(*) INTO actual FROM public.scale_specialties WHERE scale_id = system_scale AND specialty_id = specialty_a;
    IF actual <> 1 THEN RAISE EXCEPTION 'System scale hidden'; END IF;
    SELECT count(*) INTO actual FROM public.scale_specialties WHERE scale_id = scale_b AND specialty_id = specialty_a;
    IF actual <> 0 THEN RAISE EXCEPTION 'Foreign clinic scale exposed'; END IF;
    SELECT count(*) INTO actual FROM public.scale_specialties WHERE scale_id = system_scale AND specialty_id = specialty_b;
    IF actual <> 0 THEN RAISE EXCEPTION 'Foreign specialty exposed'; END IF;
    RESET ROLE;

    member_id := gen_random_uuid();
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', member_id, 'role', 'authenticated', 'aal', 'aal1')::text, true);
    PERFORM set_config('request.jwt.claim.sub', member_id::text, true);
    SET LOCAL ROLE authenticated;
    FOREACH table_name IN ARRAY ARRAY['prontuario_resource_catalog','clinical_modules','permission_templates','mfa_policy','scale_specialties'] LOOP
      EXECUTE format('SELECT count(*) FROM public.%I', table_name) INTO actual;
      IF actual <> 0 THEN RAISE EXCEPTION 'Unlinked identity can read %', table_name; END IF;
    END LOOP;
    RESET ROLE;

    PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    SET LOCAL ROLE anon;
    FOREACH table_name IN ARRAY ARRAY['prontuario_resource_catalog','clinical_modules','permission_templates','mfa_policy','scale_specialties'] LOOP
      BEGIN
        EXECUTE format('SELECT count(*) FROM public.%I', table_name) INTO actual;
        IF actual <> 0 THEN RAISE EXCEPTION 'Anonymous access to %', table_name; END IF;
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
    END LOOP;
    RESET ROLE;
    RAISE EXCEPTION USING ERRCODE = 'ZX001', MESSAGE = 'rollback successful fixtures';
  EXCEPTION WHEN SQLSTATE 'ZX001' THEN
    RAISE NOTICE 'PASS: 19 database access assertions; fixtures rolled back';
  END;
END;
$test$;