import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { resolveSpecialtyFilterId } from '@/lib/specialtyIdResolver';

/** Shared current-source read, scoped to the patient, clinic and aesthetics specialty. */
export function useEsteticaAnamnesisRecords(patientId: string | null, clinicId: string | null) {
  return useQuery({
    queryKey: ['anamnesis-records', 'estetica-read', patientId, clinicId],
    queryFn: async () => {
      if (!patientId || !clinicId) return [];
      const specialtyId = await resolveSpecialtyFilterId(clinicId, 'estetica');
      const { data, error } = await supabase.from('anamnesis_records')
        .select('id, clinic_id, patient_id, professional_id, appointment_id, created_at, status, responses, data, professionals:professional_id(full_name), anamnesis_templates:template_id(name, template_type)')
        .eq('clinic_id', clinicId).eq('patient_id', patientId).eq('specialty_id', specialtyId)
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!patientId && !!clinicId,
    staleTime: 0,
    refetchOnMount: 'always',
  });
}