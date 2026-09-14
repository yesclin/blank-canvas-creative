DO $$
DECLARE
  t text;
  c text;
  restrict_tables text[] := ARRAY[
    'clinical_documents','clinical_evolutions','anamnesis_records',
    'clinical_attendance_documents','clinical_attendance_document_history','clinical_attendance_document_notes',
    'documentos_clinicos','patient_generated_documents','sessoes_psicologia',
    'medical_record_signatures','signature_evidence','clinical_addendums',
    'patients','patient_clinical_data','patient_insurances',
    'appointments','appointment_sessions','appointment_payments',
    'finance_transactions','finance_audit_logs','sales','commission_entries','cash_movements',
    'audit_logs','profiles','user_roles','professionals',
    'inventory_items','inventory_batches','inventory_movements','clinical_performed_procedures'
  ];
BEGIN
  FOREACH t IN ARRAY restrict_tables LOOP
    IF to_regclass('public.'||t) IS NULL THEN
      RAISE NOTICE 'skip missing table %', t; CONTINUE;
    END IF;

    -- remove qualquer FK atual de clinic_id (em geral ON DELETE CASCADE)
    FOR c IN
      SELECT pc.conname FROM pg_constraint pc
      JOIN pg_class pcl ON pcl.oid = pc.conrelid
      JOIN pg_namespace n ON n.oid = pcl.relnamespace
      WHERE n.nspname='public' AND pcl.relname=t AND pc.contype='f'
        AND pg_get_constraintdef(pc.oid) LIKE 'FOREIGN KEY (clinic_id)%'
    LOOP
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', t, c);
    END LOOP;

    EXECUTE format(
      'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON UPDATE NO ACTION ON DELETE RESTRICT NOT VALID',
      t, t||'_clinic_id_fkey');
    EXECUTE format('ALTER TABLE public.%I VALIDATE CONSTRAINT %I', t, t||'_clinic_id_fkey');

    -- índice de apoio em clinic_id (reutiliza qualquer índice existente que comece por clinic_id)
    IF NOT EXISTS (
      SELECT 1 FROM pg_index i
      JOIN pg_class ic ON ic.oid=i.indexrelid
      JOIN pg_class tc ON tc.oid=i.indrelid
      JOIN pg_namespace n ON n.oid=tc.relnamespace
      JOIN pg_attribute a ON a.attrelid=tc.oid AND a.attnum=i.indkey[0]
      WHERE n.nspname='public' AND tc.relname=t AND a.attname='clinic_id'
    ) THEN
      EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (clinic_id)', 'idx_'||t||'_clinic_id', t);
    END IF;
  END LOOP;
END $$;

-- notificações: dado transitório, cascata é aceitável
DO $$
BEGIN
  IF to_regclass('public.user_notifications') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_constraint pc JOIN pg_class pcl ON pcl.oid=pc.conrelid
       JOIN pg_namespace n ON n.oid=pcl.relnamespace
       WHERE n.nspname='public' AND pcl.relname='user_notifications' AND pc.contype='f'
         AND pg_get_constraintdef(pc.oid) LIKE 'FOREIGN KEY (clinic_id)%'
     ) THEN
    ALTER TABLE public.user_notifications
      ADD CONSTRAINT user_notifications_clinic_id_fkey
      FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE NOT VALID;
    ALTER TABLE public.user_notifications VALIDATE CONSTRAINT user_notifications_clinic_id_fkey;
  END IF;
END $$;