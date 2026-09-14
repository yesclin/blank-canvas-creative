-- Lote 5A: clinic_id CASCADE -> RESTRICT (dados persistentes/administrativos)
-- Rollback: recriar cada constraint com ON DELETE CASCADE.
DO $$
DECLARE
  t text;
  cname text;
  tables text[] := array[
    'access_logs','cash_registers','professional_payouts','stock_movements','material_consumption',
    'products','product_kits','inventory_kits','procedure_consumption_templates','procedure_consumption_kits',
    'finance_permissions','module_permissions','crm_goals','crm_pipeline_stages','crm_loss_reasons',
    'saved_segments','marketing_model_library','support_tickets','automation_rules','anamnesis_templates',
    'clinical_scales','custom_prontuario_fields','modelos_documento','modelos_receita_profissional',
    'professional_schedules','professional_schedule_config','schedule_blocks','appointment_types',
    'appointment_rules','appointment_statuses','system_security_settings'
  ];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    SELECT c.conname INTO cname
    FROM pg_constraint c
    JOIN unnest(c.conkey) k ON true
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k
    WHERE c.contype = 'f'
      AND c.connamespace = 'public'::regnamespace
      AND c.conrelid = format('public.%I', t)::regclass
      AND c.confrelid = 'public.clinics'::regclass
      AND a.attname = 'clinic_id'
      AND c.confdeltype = 'c'
    LIMIT 1;

    IF cname IS NULL THEN
      RAISE NOTICE 'Ignorado (sem FK em cascata): %', t;
      CONTINUE;
    END IF;

    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', t, cname);
    EXECUTE format(
      'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID',
      t, cname);
    EXECUTE format('ALTER TABLE public.%I VALIDATE CONSTRAINT %I', t, cname);
    cname := NULL;
  END LOOP;
END $$;