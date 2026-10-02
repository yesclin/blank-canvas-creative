ALTER TABLE public.professionals
  ADD COLUMN IF NOT EXISTS provides_care boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS professional_type text;

COMMENT ON COLUMN public.professionals.provides_care IS 'Pessoa realiza atendimentos (distinto de is_active).';

-- Autoedição limitada
CREATE POLICY "Professional updates own record"
ON public.professionals FOR UPDATE TO authenticated
USING (user_id = auth.uid() AND clinic_id = public.user_clinic_id(auth.uid()))
WITH CHECK (user_id = auth.uid() AND clinic_id = public.user_clinic_id(auth.uid()));

CREATE OR REPLACE FUNCTION public.enforce_professional_self_edit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_clinic_admin(auth.uid(), OLD.clinic_id) THEN
    RETURN NEW;
  END IF;
  IF NEW.clinic_id IS DISTINCT FROM OLD.clinic_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.is_active IS DISTINCT FROM OLD.is_active
     OR NEW.provides_care IS DISTINCT FROM OLD.provides_care
     OR NEW.is_technical_responsible IS DISTINCT FROM OLD.is_technical_responsible
     OR NEW.specialty_id IS DISTINCT FROM OLD.specialty_id
     OR NEW.primary_specialty_id IS DISTINCT FROM OLD.primary_specialty_id THEN
    RAISE EXCEPTION 'PROFESSIONAL_ADMIN_FIELD: campo administrativo só pode ser alterado por administrador' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.enforce_professional_self_edit() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER zz_professional_self_edit BEFORE UPDATE ON public.professionals
FOR EACH ROW EXECUTE FUNCTION public.enforce_professional_self_edit();

-- Dados privados: autoescrita
CREATE POLICY "Professional inserts own private data"
ON public.professional_private_data FOR INSERT TO authenticated
WITH CHECK (EXISTS (SELECT 1 FROM public.professionals p
  WHERE p.id = professional_id AND p.user_id = auth.uid() AND p.clinic_id = professional_private_data.clinic_id));

CREATE POLICY "Professional updates own private data"
ON public.professional_private_data FOR UPDATE TO authenticated
USING (EXISTS (SELECT 1 FROM public.professionals p
  WHERE p.id = professional_id AND p.user_id = auth.uid() AND p.clinic_id = professional_private_data.clinic_id))
WITH CHECK (EXISTS (SELECT 1 FROM public.professionals p
  WHERE p.id = professional_id AND p.user_id = auth.uid() AND p.clinic_id = professional_private_data.clinic_id));

-- Booking público
CREATE OR REPLACE FUNCTION public.get_public_professionals__inner(_clinic_id uuid, _specialty_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, full_name text, avatar_url text, registration_number text, color text)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT p.id, p.full_name, p.avatar_url, p.registration_number, p.color
  FROM public.professionals p
  WHERE p.clinic_id = _clinic_id
    AND p.is_active = true
    AND p.provides_care = true
    AND EXISTS (SELECT 1 FROM public.clinics c WHERE c.id = p.clinic_id AND c.public_booking_enabled = true)
    AND (
      _specialty_id IS NULL
      OR EXISTS (SELECT 1 FROM public.professional_specialties ps
                 WHERE ps.professional_id = p.id AND ps.specialty_id = _specialty_id)
    )
  ORDER BY p.full_name;
$function$;