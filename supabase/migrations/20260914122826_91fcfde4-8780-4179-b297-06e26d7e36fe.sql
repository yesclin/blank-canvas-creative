DO $$
DECLARE
  t text;
  cn text;
  tables text[] := ARRAY[
    'crm_leads','crm_opportunities','crm_opportunity_history','crm_quotes','crm_quote_items','crm_followups',
    'clinic_channel_integrations','clinic_subscriptions','clinic_document_settings','clinic_signature_settings',
    'clinic_teleconsultation_settings','clinical_consent_terms','clinical_consent_acceptances','consent_terms',
    'patient_consents','payment_methods','message_logs','message_templates','procedures','specialties','rooms',
    'clinic_resources','user_invitations','user_audit_logs','documentos_log','professional_signatures',
    'finance_categories','commission_rules','insurances','medical_record_templates'
  ];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    SELECT c.conname INTO cn
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f'
      AND c.conrelid = ('public.' || t)::regclass
      AND c.confrelid = 'public.clinics'::regclass
      AND a.attname = 'clinic_id'
      AND array_length(c.conkey, 1) = 1
    LIMIT 1;

    IF cn IS NULL THEN
      RAISE EXCEPTION 'FK de clinic_id nao encontrada em %', t;
    END IF;

    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', t, cn);
    EXECUTE format(
      'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID',
      t, t || '_clinic_id_fkey'
    );
    EXECUTE format('ALTER TABLE public.%I VALIDATE CONSTRAINT %I', t, t || '_clinic_id_fkey');
  END LOOP;
END $$;