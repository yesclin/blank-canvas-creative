CREATE OR REPLACE FUNCTION public.enforce_clinical_document_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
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
    -- The consolidated document is created already locked: the FIRST signature
    -- must still be able to write its own integrity fields (never the content).
    IF v_first_signature THEN
      v_allowed := ARRAY['updated_at','pdf_url','status','signed_at','signed_by',
                         'signature_metadata','hash_sha256','is_locked','locked_at'];
    ELSE
      v_allowed := ARRAY['updated_at','pdf_url','status'];
    END IF;
  ELSIF TG_TABLE_NAME = 'documentos_clinicos' THEN
    v_locked := v_status IN ('emitido','assinado','finalizado','cancelado');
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

  -- Status may only move forward to a formal cancellation (or to "signed" on the
  -- first signature of the consolidated document).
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
$$;

REVOKE ALL ON FUNCTION public.enforce_clinical_document_immutability() FROM PUBLIC, anon, authenticated;