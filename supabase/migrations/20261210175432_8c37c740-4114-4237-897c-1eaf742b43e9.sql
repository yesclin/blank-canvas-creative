ALTER POLICY "Catalog readable by authenticated" ON public.prontuario_resource_catalog TO authenticated USING ((SELECT public.user_clinic_id((SELECT auth.uid()))) IS NOT NULL OR (SELECT public.is_platform_admin((SELECT auth.uid()))));
ALTER POLICY "Anyone can view clinical modules" ON public.clinical_modules TO authenticated USING ((SELECT public.user_clinic_id((SELECT auth.uid()))) IS NOT NULL OR (SELECT public.is_platform_admin((SELECT auth.uid()))));
ALTER POLICY "Anyone can view permission templates" ON public.permission_templates TO authenticated USING ((SELECT public.user_clinic_id((SELECT auth.uid()))) IS NOT NULL OR (SELECT public.is_platform_admin((SELECT auth.uid()))));
ALTER POLICY "mfa_policy_read_authenticated" ON public.mfa_policy TO authenticated USING (id = true AND ((SELECT public.user_clinic_id((SELECT auth.uid()))) IS NOT NULL OR (SELECT public.is_platform_admin((SELECT auth.uid())))));
ALTER POLICY "Anyone can view scale specialties" ON public.scale_specialties TO authenticated USING (
  (SELECT public.user_clinic_id((SELECT auth.uid()))) IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM public.clinical_scales cs
    WHERE cs.id = scale_specialties.scale_id
      AND (cs.is_system = true OR cs.clinic_id = (SELECT public.user_clinic_id((SELECT auth.uid()))))
  )
  AND EXISTS (
    SELECT 1 FROM public.specialties s
    WHERE s.id = scale_specialties.specialty_id
      AND (s.clinic_id IS NULL OR s.clinic_id = (SELECT public.user_clinic_id((SELECT auth.uid()))))
  )
);