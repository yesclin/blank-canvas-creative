-- 1) Imutabilidade de receita assinada: reaproveita o motor já existente
CREATE OR REPLACE FUNCTION public.enforce_clinical_document_immutability()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_old jsonb := to_jsonb(OLD);
  v_new jsonb;
  v_locked boolean := false;
  v_allowed text[] := ARRAY['updated_at'];
  v_changed text[] := ARRAY[]::text[];
  v_status text;
  v_key text;
  v_first_signature boolean := false;
BEGIN
  v_status := COALESCE(v_old->>'status', '');
  IF TG_OP = 'UPDATE' THEN
    v_new := to_jsonb(NEW);
    v_first_signature := (v_old->>'signed_at') IS NULL AND (v_new->>'signed_at') IS NOT NULL;
  END IF;

  IF TG_TABLE_NAME = 'clinical_documents' THEN
    v_locked := v_status IN ('assinado','emitido','finalizado','cancelado')
                OR v_old->>'signed_at' IS NOT NULL;
    v_allowed := ARRAY['updated_at','pdf_url','is_revoked','revoked_at','revoked_by',
                       'revoked_reason','replaced_by_document_id','status'];
  ELSIF TG_TABLE_NAME = 'clinical_evolutions' THEN
    v_locked := v_status IN ('assinado','finalizado') OR v_old->>'signed_at' IS NOT NULL;
  ELSIF TG_TABLE_NAME = 'anamnesis_records' THEN
    v_locked := v_status IN ('assinado','finalizado') OR v_old->>'signed_at' IS NOT NULL;
  ELSIF TG_TABLE_NAME = 'clinical_attendance_documents' THEN
    v_locked := COALESCE((v_old->>'is_locked')::boolean, false)
                OR v_old->>'signed_at' IS NOT NULL
                OR v_status IN ('signed','cancelled');
    IF v_first_signature THEN
      v_allowed := ARRAY['updated_at','pdf_url','status','signed_at','signed_by',
                         'signature_metadata','hash_sha256','is_locked','locked_at'];
    ELSE
      v_allowed := ARRAY['updated_at','pdf_url','status'];
    END IF;
  ELSIF TG_TABLE_NAME = 'documentos_clinicos' THEN
    v_locked := v_status IN ('emitido','assinado','finalizado','cancelado');
    v_allowed := ARRAY['updated_at','status'];
  ELSIF TG_TABLE_NAME = 'patient_prescricoes' THEN
    v_locked := v_status IN ('assinada','cancelada') OR v_old->>'signed_at' IS NOT NULL;
    v_allowed := ARRAY['updated_at','status'];
  ELSIF TG_TABLE_NAME = 'patient_generated_documents' THEN
    v_locked := v_status IN ('emitido','assinado','finalizado')
                OR v_old->>'signed_at' IS NOT NULL;
    v_allowed := ARRAY['updated_at','pdf_url'];
  ELSIF TG_TABLE_NAME = 'sessoes_psicologia' THEN
    v_locked := v_status IN ('assinada','finalizada') OR v_old->>'assinada_em' IS NOT NULL;
  ELSE
    v_locked := v_status IN ('assinado','assinada','emitido','finalizado');
  END IF;

  IF NOT v_locked AND TG_TABLE_NAME IN ('clinical_documents','clinical_evolutions',
        'anamnesis_records','clinical_attendance_documents') THEN
    SELECT EXISTS (
      SELECT 1 FROM public.medical_record_signatures s
      WHERE s.record_id = OLD.id AND COALESCE(s.is_revoked, false) = false
    ) INTO v_locked;
  END IF;

  IF NOT v_locked THEN
    RETURN CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CLINICAL_RECORD_IMMUTABLE: documento clínico finalizado/assinado não pode ser excluído (% %).', TG_TABLE_NAME, OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  FOR v_key IN SELECT jsonb_object_keys(v_old) LOOP
    IF (v_old->v_key) IS DISTINCT FROM (v_new->v_key) AND NOT (v_key = ANY (v_allowed)) THEN
      v_changed := v_changed || v_key;
    END IF;
  END LOOP;

  IF array_length(v_changed, 1) > 0 THEN
    RAISE EXCEPTION 'CLINICAL_RECORD_IMMUTABLE: documento finalizado/assinado é imutável. Campos bloqueados: %. Utilize adendo/correção formal.', array_to_string(v_changed, ', ')
      USING ERRCODE = 'check_violation';
  END IF;

  IF (v_new->>'status') IS DISTINCT FROM (v_old->>'status') THEN
    IF TG_TABLE_NAME = 'clinical_attendance_documents' THEN
      IF NOT ((v_first_signature AND (v_new->>'status') = 'signed')
              OR (v_new->>'status') = 'cancelled') THEN
        RAISE EXCEPTION 'CLINICAL_RECORD_IMMUTABLE: situação de documento bloqueado só pode mudar para assinado (na assinatura) ou cancelado.'
          USING ERRCODE = 'check_violation';
      END IF;
    ELSIF TG_TABLE_NAME IN ('clinical_documents','documentos_clinicos') THEN
      IF (v_new->>'status') <> 'cancelado' THEN
        RAISE EXCEPTION 'CLINICAL_RECORD_IMMUTABLE: só é permitido cancelar formalmente um documento finalizado (situação atual: %).', v_status
          USING ERRCODE = 'check_violation';
      END IF;
    ELSIF TG_TABLE_NAME = 'patient_prescricoes' THEN
      IF (v_new->>'status') <> 'cancelada' THEN
        RAISE EXCEPTION 'CLINICAL_RECORD_IMMUTABLE: receita assinada só pode ser formalmente cancelada (situação atual: %).', v_status
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;

  IF TG_TABLE_NAME = 'clinical_documents' THEN
    IF COALESCE((v_old->>'is_revoked')::boolean, false) = true
       AND COALESCE((v_new->>'is_revoked')::boolean, false) = false THEN
      RAISE EXCEPTION 'CLINICAL_RECORD_IMMUTABLE: revogação de documento não pode ser desfeita.'
        USING ERRCODE = 'check_violation';
    END IF;
    IF COALESCE((v_new->>'is_revoked')::boolean, false) = true
       AND COALESCE((v_old->>'is_revoked')::boolean, false) = false
       AND NULLIF(trim(COALESCE(v_new->>'revoked_reason','')), '') IS NULL THEN
      RAISE EXCEPTION 'CLINICAL_RECORD_IMMUTABLE: informe o motivo da revogação.'
        USING ERRCODE = 'check_violation';
    END IF;
    IF (v_old->>'replaced_by_document_id') IS NOT NULL
       AND (v_new->>'replaced_by_document_id') IS DISTINCT FROM (v_old->>'replaced_by_document_id') THEN
      RAISE EXCEPTION 'CLINICAL_RECORD_IMMUTABLE: vínculo de substituição já registrado não pode ser alterado.'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF v_old IS DISTINCT FROM v_new THEN
    PERFORM public.log_clinical_integrity_event(
      NULLIF(v_new->>'clinic_id','')::uuid,
      TG_TABLE_NAME,
      NULLIF(v_new->>'id','')::uuid,
      NULLIF(v_new->>'patient_id','')::uuid,
      CASE WHEN v_first_signature THEN 'signed' ELSE 'post_lock_update' END,
      COALESCE(NULLIF(trim(COALESCE(v_new->>'revoked_reason','')), ''),
               CASE WHEN v_first_signature THEN 'Assinatura do documento consolidado'
                    ELSE 'Atualização técnica permitida após finalização/assinatura' END),
      v_old,
      v_new
    );
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS zz_clinical_immutability ON public.patient_prescricoes;
CREATE TRIGGER zz_clinical_immutability
  BEFORE UPDATE OR DELETE ON public.patient_prescricoes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_clinical_document_immutability();

-- 2) Itens: imutabilidade após assinatura + bloqueio de clínica pela receita pai
CREATE OR REPLACE FUNCTION public.enforce_prescricao_item_write_rules()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_ids uuid[];
  v_id uuid;
  v_clinic uuid;
  v_status text;
  v_signed timestamptz;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_ids := ARRAY[OLD.prescricao_id];
  ELSIF TG_OP = 'INSERT' THEN
    v_ids := ARRAY[NEW.prescricao_id];
  ELSE
    v_ids := ARRAY[NEW.prescricao_id, OLD.prescricao_id];
  END IF;

  FOREACH v_id IN ARRAY v_ids LOOP
    IF v_id IS NULL THEN CONTINUE; END IF;

    SELECT p.clinic_id, COALESCE(p.status,''), p.signed_at
      INTO v_clinic, v_status, v_signed
      FROM public.patient_prescricoes p WHERE p.id = v_id;

    IF v_clinic IS NULL THEN
      RAISE EXCEPTION 'PRESCRICAO_NOT_FOUND: receita vinculada ao medicamento não foi encontrada.'
        USING ERRCODE = 'check_violation';
    END IF;

    IF NOT public.clinic_can_mutate(v_clinic) THEN
      RAISE EXCEPTION 'CLINIC_WRITE_BLOCKED: A assinatura desta clínica está em atraso, bloqueada ou cancelada. Alterações de dados estão suspensas até a regularização.'
        USING ERRCODE = 'check_violation';
    END IF;

    IF v_status IN ('assinada','cancelada') OR v_signed IS NOT NULL THEN
      RAISE EXCEPTION 'CLINICAL_RECORD_IMMUTABLE: receita assinada é imutável — medicamentos não podem ser incluídos, alterados ou removidos.'
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS zz_prescricao_item_write_rules ON public.patient_prescricao_itens;
CREATE TRIGGER zz_prescricao_item_write_rules
  BEFORE INSERT OR UPDATE OR DELETE ON public.patient_prescricao_itens
  FOR EACH ROW EXECUTE FUNCTION public.enforce_prescricao_item_write_rules();

-- 3) Auditoria da receita (reaproveita tg_audit_event / audit_logs)
DROP TRIGGER IF EXISTS audit_patient_prescricoes ON public.patient_prescricoes;
CREATE TRIGGER audit_patient_prescricoes
  AFTER INSERT OR UPDATE OR DELETE ON public.patient_prescricoes
  FOR EACH ROW EXECUTE FUNCTION public.tg_audit_event('prontuario');

-- Auditoria dos itens: itens não possuem clinic_id, então resolvem pela receita pai
CREATE OR REPLACE FUNCTION public.tg_audit_prescricao_item()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_row jsonb := COALESCE(to_jsonb(NEW), to_jsonb(OLD));
  v_presc uuid := NULLIF(v_row->>'prescricao_id','')::uuid;
  v_clinic uuid;
  v_patient uuid;
BEGIN
  SELECT p.clinic_id, p.patient_id INTO v_clinic, v_patient
    FROM public.patient_prescricoes p WHERE p.id = v_presc;

  IF v_clinic IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  PERFORM public.log_clinical_integrity_event(
    v_clinic,
    'patient_prescricao_itens',
    NULLIF(v_row->>'id','')::uuid,
    v_patient,
    CASE TG_OP WHEN 'INSERT' THEN 'created' WHEN 'UPDATE' THEN 'updated' ELSE 'deleted' END,
    'Medicamento de receita em rascunho: ' || lower(TG_OP),
    CASE WHEN TG_OP IN ('UPDATE','DELETE') THEN to_jsonb(OLD) ELSE NULL END,
    CASE WHEN TG_OP IN ('INSERT','UPDATE') THEN to_jsonb(NEW) ELSE NULL END
  );

  RETURN COALESCE(NEW, OLD);
END;
$function$;

DROP TRIGGER IF EXISTS audit_patient_prescricao_itens ON public.patient_prescricao_itens;
CREATE TRIGGER audit_patient_prescricao_itens
  AFTER INSERT OR UPDATE OR DELETE ON public.patient_prescricao_itens
  FOR EACH ROW EXECUTE FUNCTION public.tg_audit_prescricao_item();

-- 4) Campos do profissional para futura integração (opcionais)
ALTER TABLE public.professionals
  ADD COLUMN IF NOT EXISTS cpf text,
  ADD COLUMN IF NOT EXISTS birth_date date;

COMMENT ON COLUMN public.professionals.cpf IS 'CPF do profissional (opcional). Dado pessoal: visível apenas para usuários da própria clínica.';
COMMENT ON COLUMN public.professionals.birth_date IS 'Data de nascimento do profissional (opcional, formato civil YYYY-MM-DD).';