REVOKE ALL ON FUNCTION public.clinic_integration_enabled(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clinic_integration_enabled(uuid, text) TO service_role;