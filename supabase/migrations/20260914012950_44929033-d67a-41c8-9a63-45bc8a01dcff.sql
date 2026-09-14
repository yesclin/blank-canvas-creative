CREATE OR REPLACE FUNCTION public.prevent_signed_record_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old jsonb;
  v_new jsonb;
  v_changed text[] := '{}';
  k text;
  v_allowed text[] := ARRAY['updated_at'];
BEGIN
  -- Not signed: nothing to enforce here
  IF OLD.status IS DISTINCT FROM 'assinado' THEN
    RETURN NEW;
  END IF;

  -- Formal cancellation remains allowed (legacy behaviour)
  IF NEW.status = 'cancelado' THEN
    RETURN NEW;
  END IF;

  v_old := to_jsonb(OLD);
  v_new := to_jsonb(NEW);

  FOR k IN SELECT jsonb_object_keys(v_new) LOOP
    IF v_old -> k IS DISTINCT FROM v_new -> k THEN
      v_changed := array_append(v_changed, k);
    END IF;
  END LOOP;

  -- Technical PDF reference: only on clinical_documents, only first fill
  IF TG_TABLE_NAME = 'clinical_documents' THEN
    IF 'pdf_url' = ANY (v_changed) THEN
      IF OLD.pdf_url IS NOT NULL THEN
        RAISE EXCEPTION 'PDF_ALREADY_ATTACHED: O PDF deste documento assinado já foi anexado e não pode ser substituído.';
      END IF;
      IF NEW.pdf_url IS NULL OR btrim(NEW.pdf_url) = '' THEN
        RAISE EXCEPTION 'PDF_INVALID: Referência de PDF inválida.';
      END IF;
      v_allowed := array_append(v_allowed, 'pdf_url');
    END IF;
  END IF;

  -- Anything outside the technical whitelist keeps the legacy block
  IF EXISTS (SELECT 1 FROM unnest(v_changed) c WHERE c <> ALL (v_allowed)) THEN
    RAISE EXCEPTION 'Registros assinados são imutáveis. Não é possível editar após assinatura.';
  END IF;

  IF 'pdf_url' = ANY (v_changed) THEN
    PERFORM public.log_clinical_integrity_event(
      OLD.clinic_id,
      TG_TABLE_NAME,
      OLD.id,
      OLD.patient_id,
      'document_pdf_attached',
      'PDF gerado anexado a documento assinado (primeiro anexo)',
      jsonb_build_object('pdf_url', OLD.pdf_url),
      jsonb_build_object('pdf_url', NEW.pdf_url)
    );
  END IF;

  RETURN NEW;
END;
$$;