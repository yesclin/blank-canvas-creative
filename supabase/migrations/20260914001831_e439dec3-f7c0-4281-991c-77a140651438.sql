-- =========================================================================
-- Clinical document integrity: database-level immutability after finalize/sign
-- Applies to every caller (owner, admin, professional, super admin, service
-- role) because it is enforced by BEFORE triggers, not by RLS.
-- =========================================================================

CREATE OR REPLACE FUNCTION public.log_clinical_integrity_event(
  _clinic_id uuid,
  _table text,
  _record_id uuid,
  _patient_id uuid,
  _action text,
  _description text,
  _old jsonb,
  _new jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_name text;
  v_email text;
  v_role text;
BEGIN
  IF _clinic_id IS NULL THEN
    RETURN;
  END IF;

  IF v_user IS NOT NULL THEN
    SELECT p.full_name, p.email INTO v_name, v_email
      FROM public.profiles p WHERE p.user_id = v_user LIMIT 1;
    SELECT ur.role::text INTO v_role
      FROM public.user_roles ur
      WHERE ur.user_id = v_user AND ur.clinic_id = _clinic_id LIMIT 1;
  END IF;

  INSERT INTO public.audit_logs (
    clinic_id, user_id, user_name, user_email, user_role,
    module, action, entity_type, table_name, record_id,
    patient_id, old_data, new_data, description
  ) VALUES (
    _clinic_id, v_user, v_name, v_email, v_role,
    'prontuario', _action, _table, _table, _record_id,
    _patient_id, _old, _new, _description
  );
END;
$$;

REVOKE ALL ON FUNCTION public.log_clinical_integrity_event(uuid, text, uuid, uuid, text, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;

-- -------------------------------------------------------------------------
-- Generic immutability guard for clinical document tables
-- -------------------------------------------------------------------------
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
BEGIN
  v_status := COALESCE(v_old->>'status', '');

  -- 1. Is the stored row already finalized / signed / locked?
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
                OR v_status IN ('signed','locked','finalized');
    v_allowed := ARRAY['updated_at','pdf_url'];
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

  -- A signature row pointing at this record also locks it.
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

  -- 2. Finalized rows can never be deleted.
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CLINICAL_RECORD_IMMUTABLE: documento clínico finalizado/assinado não pode ser excluído (% %).', TG_TABLE_NAME, OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  v_new := to_jsonb(NEW);

  FOR v_key IN SELECT jsonb_object_keys(v_old) LOOP
    IF (v_old->v_key) IS DISTINCT FROM (v_new->v_key) AND NOT (v_key = ANY (v_allowed)) THEN
      v_changed := v_changed || v_key;
    END IF;
  END LOOP;

  IF array_length(v_changed, 1) > 0 THEN
    RAISE EXCEPTION 'CLINICAL_RECORD_IMMUTABLE: documento finalizado/assinado é imutável. Campos bloqueados: %. Utilize adendo/correção formal.', array_to_string(v_changed, ', ')
      USING ERRCODE = 'check_violation';
  END IF;

  -- 3. Guard the semantics of the few mutable fields.
  IF TG_TABLE_NAME IN ('clinical_documents','documentos_clinicos')
     AND (v_new->>'status') IS DISTINCT FROM (v_old->>'status') THEN
    IF (v_new->>'status') NOT IN ('cancelado') THEN
      RAISE EXCEPTION 'CLINICAL_RECORD_IMMUTABLE: só é permitido cancelar formalmente um documento finalizado (status atual: %).', v_status
        USING ERRCODE = 'check_violation';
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
       AND COALESCE(NULLIF(trim(v_new->>'revoked_reason'), ''), NULL) IS NULL THEN
      RAISE EXCEPTION 'CLINICAL_RECORD_IMMUTABLE: informe o motivo da revogação.'
        USING ERRCODE = 'check_violation';
    END IF;
    IF (v_old->>'replaced_by_document_id') IS NOT NULL
       AND (v_new->>'replaced_by_document_id') IS DISTINCT FROM (v_old->>'replaced_by_document_id') THEN
      RAISE EXCEPTION 'CLINICAL_RECORD_IMMUTABLE: vínculo de substituição já registrado não pode ser alterado.'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- 4. Audit every accepted change made after the lock.
  IF v_old IS DISTINCT FROM v_new THEN
    PERFORM public.log_clinical_integrity_event(
      NULLIF(v_new->>'clinic_id','')::uuid,
      TG_TABLE_NAME,
      NULLIF(v_new->>'id','')::uuid,
      NULLIF(v_new->>'patient_id','')::uuid,
      'post_lock_update',
      COALESCE(NULLIF(trim(v_new->>'revoked_reason'), ''), 'Atualização técnica permitida após finalização/assinatura'),
      v_old,
      v_new
    );
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_clinical_document_immutability() FROM PUBLIC, anon, authenticated;

-- Attach with a "zz_" name so it runs after the existing BEFORE triggers
-- (signature metadata, edit window, updated_at) already in place.
DROP TRIGGER IF EXISTS zz_clinical_immutability ON public.clinical_documents;
CREATE TRIGGER zz_clinical_immutability BEFORE UPDATE OR DELETE ON public.clinical_documents
  FOR EACH ROW EXECUTE FUNCTION public.enforce_clinical_document_immutability();

DROP TRIGGER IF EXISTS zz_clinical_immutability ON public.clinical_evolutions;
CREATE TRIGGER zz_clinical_immutability BEFORE UPDATE OR DELETE ON public.clinical_evolutions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_clinical_document_immutability();

DROP TRIGGER IF EXISTS zz_clinical_immutability ON public.anamnesis_records;
CREATE TRIGGER zz_clinical_immutability BEFORE UPDATE OR DELETE ON public.anamnesis_records
  FOR EACH ROW EXECUTE FUNCTION public.enforce_clinical_document_immutability();

DROP TRIGGER IF EXISTS zz_clinical_immutability ON public.clinical_attendance_documents;
CREATE TRIGGER zz_clinical_immutability BEFORE UPDATE OR DELETE ON public.clinical_attendance_documents
  FOR EACH ROW EXECUTE FUNCTION public.enforce_clinical_document_immutability();

DROP TRIGGER IF EXISTS zz_clinical_immutability ON public.documentos_clinicos;
CREATE TRIGGER zz_clinical_immutability BEFORE UPDATE OR DELETE ON public.documentos_clinicos
  FOR EACH ROW EXECUTE FUNCTION public.enforce_clinical_document_immutability();

DROP TRIGGER IF EXISTS zz_clinical_immutability ON public.patient_generated_documents;
CREATE TRIGGER zz_clinical_immutability BEFORE UPDATE OR DELETE ON public.patient_generated_documents
  FOR EACH ROW EXECUTE FUNCTION public.enforce_clinical_document_immutability();

DROP TRIGGER IF EXISTS zz_clinical_immutability ON public.sessoes_psicologia;
CREATE TRIGGER zz_clinical_immutability BEFORE UPDATE OR DELETE ON public.sessoes_psicologia
  FOR EACH ROW EXECUTE FUNCTION public.enforce_clinical_document_immutability();

-- -------------------------------------------------------------------------
-- Signatures: immutable, revocation-only, 5 minute self rollback (audited)
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_signature_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_old jsonb := to_jsonb(OLD);
  v_new jsonb;
  v_allowed text[] := ARRAY['is_revoked','revoked_at','revoked_by','revoke_reason'];
  v_changed text[] := ARRAY[]::text[];
  v_key text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Only the signer, on a still-valid signature, within 5 minutes.
    IF OLD.signed_by IS NOT NULL
       AND OLD.signed_by = auth.uid()
       AND COALESCE(OLD.is_revoked, false) = false
       AND OLD.signed_at > now() - interval '5 minutes' THEN
      PERFORM public.log_clinical_integrity_event(
        OLD.clinic_id, 'medical_record_signatures', OLD.id, OLD.patient_id,
        'signature_rollback',
        'Cancelamento imediato da assinatura pelo próprio signatário (janela de 5 minutos)',
        v_old, NULL
      );
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'SIGNATURE_IMMUTABLE: assinatura não pode ser removida. Utilize revogação formal.'
      USING ERRCODE = 'check_violation';
  END IF;

  v_new := to_jsonb(NEW);

  FOR v_key IN SELECT jsonb_object_keys(v_old) LOOP
    IF (v_old->v_key) IS DISTINCT FROM (v_new->v_key) AND NOT (v_key = ANY (v_allowed)) THEN
      v_changed := v_changed || v_key;
    END IF;
  END LOOP;

  IF array_length(v_changed, 1) > 0 THEN
    RAISE EXCEPTION 'SIGNATURE_IMMUTABLE: assinatura é imutável. Campos bloqueados: %.', array_to_string(v_changed, ', ')
      USING ERRCODE = 'check_violation';
  END IF;

  IF COALESCE(OLD.is_revoked, false) = true AND COALESCE(NEW.is_revoked, false) = false THEN
    RAISE EXCEPTION 'SIGNATURE_IMMUTABLE: revogação de assinatura não pode ser desfeita.'
      USING ERRCODE = 'check_violation';
  END IF;

  IF COALESCE(NEW.is_revoked, false) = true AND COALESCE(OLD.is_revoked, false) = false THEN
    IF COALESCE(NULLIF(trim(NEW.revoke_reason), ''), NULL) IS NULL THEN
      RAISE EXCEPTION 'SIGNATURE_IMMUTABLE: informe o motivo da revogação da assinatura.'
        USING ERRCODE = 'check_violation';
    END IF;
    PERFORM public.log_clinical_integrity_event(
      NEW.clinic_id, 'medical_record_signatures', NEW.id, NEW.patient_id,
      'signature_revoked', NEW.revoke_reason, v_old, v_new
    );
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_signature_immutability() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS zz_signature_immutability ON public.medical_record_signatures;
CREATE TRIGGER zz_signature_immutability BEFORE UPDATE OR DELETE ON public.medical_record_signatures
  FOR EACH ROW EXECUTE FUNCTION public.enforce_signature_immutability();

-- Signature evidence: never editable; removable only together with its
-- parent signature (cascade of the 5 minute rollback).
CREATE OR REPLACE FUNCTION public.enforce_signature_evidence_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'SIGNATURE_IMMUTABLE: evidências de assinatura não podem ser alteradas.'
      USING ERRCODE = 'check_violation';
  END IF;

  IF EXISTS (SELECT 1 FROM public.medical_record_signatures s WHERE s.id = OLD.signature_id) THEN
    RAISE EXCEPTION 'SIGNATURE_IMMUTABLE: evidências de assinatura não podem ser removidas.'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_signature_evidence_immutability() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS zz_signature_evidence_immutability ON public.signature_evidence;
CREATE TRIGGER zz_signature_evidence_immutability BEFORE UPDATE OR DELETE ON public.signature_evidence
  FOR EACH ROW EXECUTE FUNCTION public.enforce_signature_evidence_immutability();

-- -------------------------------------------------------------------------
-- Addendums are append-only (the formal correction channel)
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_addendum_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  RAISE EXCEPTION 'ADDENDUM_APPEND_ONLY: adendos clínicos não podem ser alterados nem excluídos.'
    USING ERRCODE = 'check_violation';
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_addendum_append_only() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS zz_addendum_append_only ON public.clinical_addendums;
CREATE TRIGGER zz_addendum_append_only BEFORE UPDATE OR DELETE ON public.clinical_addendums
  FOR EACH ROW EXECUTE FUNCTION public.enforce_addendum_append_only();