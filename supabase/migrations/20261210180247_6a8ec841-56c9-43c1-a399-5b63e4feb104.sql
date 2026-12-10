CREATE OR REPLACE FUNCTION public.enforce_appointment_no_overlap()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status IN ('cancelado', 'faltou') THEN RETURN NEW; END IF;
  -- Do not revalidate settled/legacy rows on unrelated edits or active-to-active status changes.
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status NOT IN ('cancelado', 'faltou')
      AND NEW.professional_id IS NOT DISTINCT FROM OLD.professional_id
      AND NEW.scheduled_date IS NOT DISTINCT FROM OLD.scheduled_date
      AND NEW.start_time IS NOT DISTINCT FROM OLD.start_time
      AND NEW.end_time IS NOT DISTINCT FROM OLD.end_time THEN RETURN NEW; END IF;
  END IF;
  IF NEW.end_time <= NEW.start_time THEN
    RAISE EXCEPTION 'APPOINTMENT_INVALID_INTERVAL' USING ERRCODE = '22023';
  END IF;
  -- Repeatable-read snapshots cannot safely refresh after an advisory-lock wait.
  IF current_setting('transaction_isolation') = 'repeatable read' THEN
    RAISE EXCEPTION 'APPOINTMENT_RETRY_TRANSACTION' USING ERRCODE = '40001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('appointment-slot|' || NEW.professional_id::text || '|' || NEW.scheduled_date::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.appointments a
    WHERE a.professional_id = NEW.professional_id
      AND a.scheduled_date = NEW.scheduled_date
      AND a.id IS DISTINCT FROM NEW.id
      AND a.status NOT IN ('cancelado', 'faltou')
      AND a.start_time < NEW.end_time AND a.end_time > NEW.start_time
  ) THEN
    RAISE EXCEPTION 'APPOINTMENT_SLOT_OCCUPIED' USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_appointment_no_overlap() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER zz_appointment_no_overlap BEFORE INSERT OR UPDATE ON public.appointments
FOR EACH ROW EXECUTE FUNCTION public.enforce_appointment_no_overlap();

CREATE OR REPLACE FUNCTION public.create_appointment(p_appointment jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v public.appointments%ROWTYPE;
  v_id uuid;
  v_user uuid := auth.uid();
BEGIN
  v := jsonb_populate_record(NULL::public.appointments, p_appointment);
  -- Reproduce the existing internal/public insertion policies before elevated work.
  IF v_user IS NOT NULL THEN
    IF v.clinic_id IS DISTINCT FROM public.user_clinic_id(v_user) THEN
      RAISE EXCEPTION 'APPOINTMENT_NOT_AUTHORIZED' USING ERRCODE = '42501';
    END IF;
  ELSIF v.created_source IS DISTINCT FROM 'public_patient' OR NOT public.is_public_booking_enabled(v.clinic_id) THEN
    RAISE EXCEPTION 'APPOINTMENT_NOT_AUTHORIZED' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.professionals p WHERE p.id = v.professional_id AND p.clinic_id = v.clinic_id)
     OR NOT EXISTS (SELECT 1 FROM public.patients p WHERE p.id = v.patient_id AND p.clinic_id = v.clinic_id) THEN
    RAISE EXCEPTION 'APPOINTMENT_NOT_AUTHORIZED' USING ERRCODE = '42501';
  END IF;
  IF v.scheduled_date IS NULL OR v.start_time IS NULL OR v.end_time IS NULL OR v.end_time <= v.start_time THEN
    RAISE EXCEPTION 'APPOINTMENT_INVALID_INTERVAL' USING ERRCODE = '22023';
  END IF;
  IF current_setting('transaction_isolation') = 'repeatable read' THEN
    RAISE EXCEPTION 'APPOINTMENT_RETRY_TRANSACTION' USING ERRCODE = '40001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('appointment-slot|' || v.professional_id::text || '|' || v.scheduled_date::text, 0));
  -- Keep the existing availability check and its rate limits, now inside the lock/transaction.
  IF NOT public.check_slot_available(v.clinic_id, v.professional_id, v.scheduled_date, v.start_time, v.end_time) THEN
    RAISE EXCEPTION 'APPOINTMENT_SLOT_OCCUPIED' USING ERRCODE = '23P01';
  END IF;
  INSERT INTO public.appointments (
    clinic_id, patient_id, professional_id, scheduled_date, start_time, end_time,
    duration_minutes, appointment_type, payment_type, specialty_id, room_id,
    insurance_id, procedure_id, notes, is_fit_in, is_first_visit, is_return,
    status, care_mode, meeting_provider, expected_value, amount_expected,
    treatment_package_id, created_source, booking_reference
  ) VALUES (
    v.clinic_id, v.patient_id, v.professional_id, v.scheduled_date, v.start_time, v.end_time,
    COALESCE(v.duration_minutes, 30), COALESCE(v.appointment_type, 'consulta'),
    COALESCE(v.payment_type, 'particular'), v.specialty_id, v.room_id,
    v.insurance_id, v.procedure_id, v.notes, COALESCE(v.is_fit_in, false),
    COALESCE(v.is_first_visit, false), COALESCE(v.is_return, false),
    COALESCE(v.status, 'nao_confirmado'), COALESCE(v.care_mode, 'presencial'),
    v.meeting_provider, v.expected_value, COALESCE(v.amount_expected, 0),
    v.treatment_package_id, COALESCE(v.created_source, 'internal'), v.booking_reference
  ) RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.create_appointment(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_appointment(jsonb) TO anon, authenticated;
COMMENT ON FUNCTION public.create_appointment(jsonb) IS 'Atomic booking for existing internal/public flows. Returns only the new id; preserves subscription, plan, audit and finance triggers.';