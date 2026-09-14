DO $$
DECLARE t text; c text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'tiss_guides','insurance_authorizations','insurance_fee_calculations','treatment_packages',
    'patient_evolucoes','patient_prescricoes','patient_diagnosticos','patient_condutas','patient_exames_fisicos',
    'patient_anamneses','patient_documentos','patient_anamnese_psicologia','plano_terapeutico_psicologia',
    'planos_acao_crise','psychology_diagnostic_hypotheses','instrumentos_psicologicos','therapeutic_plans',
    'therapeutic_goals','recurring_session_plans','recurring_session_entries','odontograms','facial_maps',
    'interactive_map_annotations','clinical_media','aesthetic_before_after','aesthetic_products_used',
    'before_after_records','body_measurements','patient_guardians','patient_clinical_flags',
    'patient_scale_readings','clinical_alerts'
  ] LOOP
    c := t || '_clinic_id_fkey';
    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT IF EXISTS %I', t, c);
    EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID', t, c);
    EXECUTE format('ALTER TABLE public.%I VALIDATE CONSTRAINT %I', t, c);
  END LOOP;
END $$;