-- Run in the isolated PostgreSQL fixture from scripts/test_appointment_concurrency.py.
-- All test appointments are rolled back; no production or historical rows are changed.
BEGIN;
DO $$
DECLARE
  fixture_clinic uuid := '10000000-0000-0000-0000-000000000001';
  fixture_patient uuid := '20000000-0000-0000-0000-000000000001';
  fixture_professional uuid := '30000000-0000-0000-0000-000000000001';
  fixture_date date := '2099-02-01';
  fixture_status text;
  slot_count integer;
  slot_available boolean;
BEGIN
  FOREACH fixture_status IN ARRAY ARRAY['finalizado', 'cancelado', 'faltou'] LOOP
    INSERT INTO public.appointments(id, clinic_id, patient_id, professional_id,
      scheduled_date, start_time, end_time, status)
    VALUES (gen_random_uuid(), fixture_clinic, fixture_patient, fixture_professional,
      fixture_date, '09:00', '10:00', fixture_status);

    SELECT count(*) INTO slot_count FROM public.get_booked_slots(
      fixture_clinic, fixture_professional, fixture_date, fixture_date);
    SELECT public.check_slot_available(fixture_clinic, fixture_professional,
      fixture_date, '09:00'::time, '10:00'::time) INTO slot_available;

    IF fixture_status = 'finalizado' THEN
      IF slot_count <> 1 THEN RAISE EXCEPTION 'finalizado must occupy get_booked_slots'; END IF;
      IF slot_available IS DISTINCT FROM false THEN RAISE EXCEPTION 'finalizado must block check_slot_available'; END IF;
      BEGIN
        INSERT INTO public.appointments(id, clinic_id, patient_id, professional_id,
          scheduled_date, start_time, end_time, status)
        VALUES (gen_random_uuid(), fixture_clinic, fixture_patient, fixture_professional,
          fixture_date, '09:30', '10:30', 'confirmado');
        RAISE EXCEPTION 'finalizado must block the overlap trigger';
      EXCEPTION WHEN exclusion_violation THEN
        IF SQLERRM <> 'APPOINTMENT_SLOT_OCCUPIED' THEN RAISE; END IF;
      END;
      IF EXISTS (SELECT 1 FROM public.get_booked_slots(
        '10000000-0000-0000-0000-000000000002', fixture_professional, fixture_date, fixture_date))
        THEN RAISE EXCEPTION 'slots must stay scoped to clinic'; END IF;
      IF EXISTS (SELECT 1 FROM public.get_booked_slots(
        fixture_clinic, fixture_professional, fixture_date + 1, fixture_date + 1))
        THEN RAISE EXCEPTION 'slots must stay scoped to date range'; END IF;
    ELSE
      IF slot_count <> 0 THEN RAISE EXCEPTION '% must not occupy get_booked_slots', fixture_status; END IF;
      IF slot_available IS DISTINCT FROM true THEN RAISE EXCEPTION '% must not block check_slot_available', fixture_status; END IF;
      INSERT INTO public.appointments(id, clinic_id, patient_id, professional_id,
        scheduled_date, start_time, end_time, status)
      VALUES (gen_random_uuid(), fixture_clinic, fixture_patient, fixture_professional,
        fixture_date, '09:00', '10:00', 'confirmado');
    END IF;
    fixture_date := fixture_date + 1;
  END LOOP;
END $$;
ROLLBACK;