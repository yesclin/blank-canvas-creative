DO $$
DECLARE
  rec record; cn text;
BEGIN
  FOR rec IN
    SELECT * FROM (VALUES
      ('clinical_documents','patient_id','patients'),('clinical_evolutions','patient_id','patients'),('anamnesis_records','patient_id','patients'),
      ('clinical_attendance_documents','patient_id','patients'),('documentos_clinicos','patient_id','patients'),('patient_generated_documents','patient_id','patients'),
      ('sessoes_psicologia','patient_id','patients'),('clinical_addendums','patient_id','patients'),('clinical_performed_procedures','patient_id','patients'),
      ('clinical_media','patient_id','patients'),('patient_consents','patient_id','patients'),('clinical_consent_acceptances','patient_id','patients'),
      ('aesthetic_before_after','patient_id','patients'),('before_after_records','patient_id','patients'),('aesthetic_products_used','patient_id','patients'),
      ('appointments','patient_id','patients'),('appointment_sessions','patient_id','patients'),('appointment_payments','patient_id','patients'),
      ('therapeutic_plans','patient_id','patients'),('therapeutic_goals','patient_id','patients'),('recurring_session_plans','patient_id','patients'),
      ('recurring_session_entries','patient_id','patients'),
      ('appointments','professional_id','professionals'),('appointment_sessions','professional_id','professionals'),
      ('clinical_attendance_documents','professional_id','professionals'),
      ('clinical_attendance_documents','appointment_id','appointments'),('appointment_payments','appointment_id','appointments')
    ) AS v(tbl,col,tgt)
  LOOP
    SELECT c.conname INTO cn
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f'
      AND c.conrelid = ('public.' || rec.tbl)::regclass
      AND c.confrelid = ('public.' || rec.tgt)::regclass
      AND a.attname = rec.col
      AND array_length(c.conkey, 1) = 1
    LIMIT 1;

    IF cn IS NULL THEN
      RAISE EXCEPTION 'FK nao encontrada: %.% -> %', rec.tbl, rec.col, rec.tgt;
    END IF;

    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', rec.tbl, cn);
    EXECUTE format(
      'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID',
      rec.tbl, rec.tbl || '_' || rec.col || '_fkey', rec.col, rec.tgt
    );
    EXECUTE format('ALTER TABLE public.%I VALIDATE CONSTRAINT %I', rec.tbl, rec.tbl || '_' || rec.col || '_fkey');
  END LOOP;
END $$;