
-- ETAPA 2: função central (regra bruta, usada pelos triggers; sem depender de auth.uid())
CREATE OR REPLACE FUNCTION public.clinic_can_mutate(_clinic_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN _clinic_id IS NULL THEN true
    WHEN NOT EXISTS (SELECT 1 FROM public.clinic_subscriptions WHERE clinic_id=_clinic_id) THEN true
    ELSE COALESCE((SELECT status NOT IN ('overdue','canceled','blocked')
                   FROM public.clinic_subscriptions WHERE clinic_id=_clinic_id), true)
  END;
$function$;

-- Função de consulta para o cliente: só responde sobre clínicas do próprio usuário
CREATE OR REPLACE FUNCTION public.clinic_can_write(_clinic_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR _clinic_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED' USING ERRCODE='insufficient_privilege';
  END IF;
  IF NOT (public.can_access_clinic_as_staff(_clinic_id) OR public.is_platform_admin(v_uid)) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED' USING ERRCODE='insufficient_privilege';
  END IF;
  RETURN public.clinic_can_mutate(_clinic_id);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.clinic_can_write(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clinic_can_write(uuid) TO authenticated;

-- ETAPA 3: trigger central de bloqueio de escrita
CREATE OR REPLACE FUNCTION public.enforce_clinic_write_allowed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE v_clinic uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_clinic := (to_jsonb(OLD) ->> 'clinic_id')::uuid;
  ELSE
    v_clinic := (to_jsonb(NEW) ->> 'clinic_id')::uuid;
  END IF;

  IF v_clinic IS NOT NULL AND NOT public.clinic_can_mutate(v_clinic) THEN
    RAISE EXCEPTION
      'CLINIC_WRITE_BLOCKED: A assinatura desta clínica está em atraso, bloqueada ou cancelada. Alterações de dados estão suspensas até a regularização.'
      USING ERRCODE = 'check_violation';
  END IF;

  -- UPDATE não pode mover registro para uma clínica bloqueada
  IF TG_OP = 'UPDATE' THEN
    v_clinic := (to_jsonb(OLD) ->> 'clinic_id')::uuid;
    IF v_clinic IS NOT NULL AND NOT public.clinic_can_mutate(v_clinic) THEN
      RAISE EXCEPTION
        'CLINIC_WRITE_BLOCKED: A assinatura desta clínica está em atraso, bloqueada ou cancelada. Alterações de dados estão suspensas até a regularização.'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;

DO $$
DECLARE
  t text;
  tables text[] := ARRAY[
    'patients','appointments','appointment_payments','appointment_sessions','schedule_blocks',
    'clinical_evolutions','anamnesis_records','clinical_documents','clinical_attendance_documents',
    'clinical_performed_procedures','medical_record_signatures','clinical_addendums',
    'patient_documentos','patient_prescricoes','patient_evolucoes','patient_anamneses',
    'sessoes_psicologia','clinical_media','facial_maps','aesthetic_before_after',
    'finance_transactions','sales','cash_movements','cash_registers','commission_entries',
    'inventory_items','inventory_batches','inventory_movements',
    'crm_leads','crm_opportunities','crm_quotes',
    'procedures','professionals','treatment_packages','tiss_guides'
  ];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_clinic_write_guard ON public.%I', t);
    EXECUTE format(
      'CREATE TRIGGER trg_clinic_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.%I
         FOR EACH ROW EXECUTE FUNCTION public.enforce_clinic_write_allowed()', t);
  END LOOP;
END $$;
