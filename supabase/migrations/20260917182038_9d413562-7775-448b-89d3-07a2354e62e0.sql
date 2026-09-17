CREATE TABLE public.professional_private_data (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  professional_id uuid NOT NULL UNIQUE REFERENCES public.professionals(id) ON DELETE RESTRICT,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE RESTRICT,
  cpf text,
  birth_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON public.professional_private_data TO authenticated;
GRANT ALL ON public.professional_private_data TO service_role;

ALTER TABLE public.professional_private_data ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Clinic admins manage professional private data"
ON public.professional_private_data FOR SELECT TO authenticated
USING (public.is_clinic_admin(auth.uid(), clinic_id));

CREATE POLICY "Professional reads own private data"
ON public.professional_private_data FOR SELECT TO authenticated
USING (EXISTS (
  SELECT 1 FROM public.professionals p
  WHERE p.id = professional_private_data.professional_id
    AND p.user_id = auth.uid()
    AND p.clinic_id = professional_private_data.clinic_id
));

CREATE POLICY "Clinic admins insert professional private data"
ON public.professional_private_data FOR INSERT TO authenticated
WITH CHECK (
  public.is_clinic_admin(auth.uid(), clinic_id)
  AND EXISTS (
    SELECT 1 FROM public.professionals p
    WHERE p.id = professional_private_data.professional_id
      AND p.clinic_id = professional_private_data.clinic_id
  )
);

CREATE POLICY "Clinic admins update professional private data"
ON public.professional_private_data FOR UPDATE TO authenticated
USING (public.is_clinic_admin(auth.uid(), clinic_id))
WITH CHECK (public.is_clinic_admin(auth.uid(), clinic_id));

CREATE TRIGGER set_professional_private_data_updated_at
BEFORE UPDATE ON public.professional_private_data
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER trg_clinic_write_guard_professional_private_data
BEFORE INSERT OR UPDATE OR DELETE ON public.professional_private_data
FOR EACH ROW EXECUTE FUNCTION public.enforce_clinic_write_allowed();

CREATE OR REPLACE FUNCTION public.tg_audit_professional_private_data()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    v_old := jsonb_build_object(
      'cpf', CASE WHEN OLD.cpf IS NULL THEN NULL ELSE '***' || right(regexp_replace(OLD.cpf, '\D', '', 'g'), 3) END,
      'birth_date_present', (OLD.birth_date IS NOT NULL)
    );
  END IF;
  IF TG_OP <> 'DELETE' THEN
    v_new := jsonb_build_object(
      'cpf', CASE WHEN NEW.cpf IS NULL THEN NULL ELSE '***' || right(regexp_replace(NEW.cpf, '\D', '', 'g'), 3) END,
      'birth_date_present', (NEW.birth_date IS NOT NULL)
    );
  END IF;

  PERFORM public.log_clinical_integrity_event(
    COALESCE(NEW.clinic_id, OLD.clinic_id),
    'professional_private_data',
    COALESCE(NEW.id, OLD.id),
    NULL,
    lower(TG_OP),
    'Dados pessoais sensiveis do profissional (valores mascarados)',
    v_old,
    v_new
  );

  RETURN COALESCE(NEW, OLD);
END;
$$;

REVOKE ALL ON FUNCTION public.tg_audit_professional_private_data() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER audit_professional_private_data
AFTER INSERT OR UPDATE OR DELETE ON public.professional_private_data
FOR EACH ROW EXECUTE FUNCTION public.tg_audit_professional_private_data();

INSERT INTO public.professional_private_data (professional_id, clinic_id, cpf, birth_date)
SELECT id, clinic_id, cpf, birth_date
FROM public.professionals
WHERE cpf IS NOT NULL OR birth_date IS NOT NULL;

ALTER TABLE public.professionals DROP COLUMN cpf;
ALTER TABLE public.professionals DROP COLUMN birth_date;