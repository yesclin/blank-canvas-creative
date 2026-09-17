-- 1) Identidades externas de prescritor (genérico, sem segredos)
CREATE TABLE public.professional_external_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE RESTRICT,
  professional_id uuid NOT NULL REFERENCES public.professionals(id) ON DELETE RESTRICT,
  provider text NOT NULL,
  external_prescriber_id text,
  status text NOT NULL DEFAULT 'pending',
  last_synced_at timestamptz,
  last_error_code text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT professional_external_identities_provider_chk
    CHECK (provider IN ('memed')),
  CONSTRAINT professional_external_identities_status_chk
    CHECK (status IN ('pending', 'active', 'error', 'disabled')),
  CONSTRAINT professional_external_identities_unique
    UNIQUE (clinic_id, professional_id, provider)
);

GRANT SELECT ON public.professional_external_identities TO authenticated;
GRANT INSERT, UPDATE, DELETE ON public.professional_external_identities TO authenticated;
GRANT ALL ON public.professional_external_identities TO service_role;

ALTER TABLE public.professional_external_identities ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Clinic members read external identities"
  ON public.professional_external_identities FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.clinic_id = professional_external_identities.clinic_id
  ));

CREATE POLICY "Clinic admins manage external identities"
  ON public.professional_external_identities FOR ALL TO authenticated
  USING (public.is_clinic_admin(auth.uid(), clinic_id))
  WITH CHECK (
    public.is_clinic_admin(auth.uid(), clinic_id)
    AND EXISTS (
      SELECT 1 FROM public.professionals p
      WHERE p.id = professional_external_identities.professional_id
        AND p.clinic_id = professional_external_identities.clinic_id
    )
  );

CREATE TRIGGER trg_clinic_write_guard_external_identities
  BEFORE INSERT OR UPDATE OR DELETE ON public.professional_external_identities
  FOR EACH ROW EXECUTE FUNCTION public.enforce_clinic_write_allowed();

CREATE TRIGGER set_updated_at_external_identities
  BEFORE UPDATE ON public.professional_external_identities
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE INDEX idx_professional_external_identities_lookup
  ON public.professional_external_identities (clinic_id, provider, professional_id);

-- 2) Memed habilitada por clínica: reaproveita clinic_feature_overrides (chave 'memed')
CREATE OR REPLACE FUNCTION public.clinic_integration_enabled(_clinic_id uuid, _feature_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((
    SELECT o.enabled
    FROM public.clinic_feature_overrides o
    WHERE o.clinic_id = _clinic_id
      AND o.feature_key = _feature_key
      AND (o.expires_at IS NULL OR o.expires_at > now())
    ORDER BY o.created_at DESC
    LIMIT 1
  ), false);
$$;

REVOKE ALL ON FUNCTION public.clinic_integration_enabled(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clinic_integration_enabled(uuid, text) TO service_role;