/**
 * ESTÉTICA - Anamnese Estética
 * 
 * Leitura do histórico legado. Novos registros pertencem a anamnesis_records.
 */

import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { rejectLegacyEsteticaWrite } from './esteticaAnamnesisReadModel';

// Estrutura do conteúdo da anamnese estética
export interface AnamneseEsteticaContent {
  // Queixa principal
  queixa_principal: string;
  
  // Histórico de procedimentos anteriores
  procedimentos_anteriores: string;
  tem_procedimentos_anteriores: boolean;
  
  // Medicamentos em uso
  medicamentos_em_uso: string;
  usa_medicamentos: boolean;
  
  // Alergias
  alergias: string;
  tem_alergias: boolean;
  
  // Intercorrências prévias
  intercorrencias_previas: string;
  teve_intercorrencias: boolean;
  
  // Expectativas do paciente
  expectativas_paciente: string;
  
  // Observações gerais
  observacoes_gerais?: string;
  
  // Metadata de versionamento
  versao: number;
  versao_anterior_id?: string | null;
}

export interface AnamneseEsteticaRecord {
  id: string;
  patient_id: string;
  clinic_id: string;
  professional_id: string;
  appointment_id: string | null;
  content: AnamneseEsteticaContent;
  status: string;
  signed_at: string | null;
  signed_by: string | null;
  created_at: string;
  updated_at: string;
}

interface UseAnamneseEsteticaDataParams {
  patientId: string | null;
  clinicId: string | null;
  appointmentId?: string | null;
}

export function useAnamneseEsteticaData({ 
  patientId, 
  clinicId,
}: UseAnamneseEsteticaDataParams) {

  // Buscar anamnese atual (mais recente)
  const currentQuery = useQuery({
    queryKey: ['anamnese-estetica-current', patientId, clinicId],
    queryFn: async () => {
      if (!patientId || !clinicId) return null;

      const { data, error } = await supabase
        .from('clinical_evolutions')
        .select('*')
        .eq('patient_id', patientId)
        .eq('clinic_id', clinicId)
        .eq('evolution_type', 'anamnese_estetica')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error) throw error;
      
      if (!data) return null;
      
      return {
        id: data.id,
        patient_id: data.patient_id,
        clinic_id: data.clinic_id,
        professional_id: data.professional_id,
        appointment_id: data.appointment_id,
        content: data.content as unknown as AnamneseEsteticaContent,
        status: data.status,
        signed_at: data.signed_at,
        signed_by: data.signed_by,
        created_at: data.created_at,
        updated_at: data.updated_at,
      } as AnamneseEsteticaRecord;
    },
    enabled: !!patientId && !!clinicId,
  });

  // Buscar histórico de versões
  const historyQuery = useQuery({
    queryKey: ['anamnese-estetica-history', patientId, clinicId],
    queryFn: async () => {
      if (!patientId || !clinicId) return [];

      const { data, error } = await supabase
        .from('clinical_evolutions')
        .select('id, content, created_at, professional_id, signed_at')
        .eq('patient_id', patientId)
        .eq('clinic_id', clinicId)
        .eq('evolution_type', 'anamnese_estetica')
        .order('created_at', { ascending: false });

      if (error) throw error;
      
      return (data || []).map(record => ({
        id: record.id,
        versao: (record.content as Record<string, unknown>)?.versao as number || 1,
        created_at: record.created_at,
        professional_id: record.professional_id,
        signed_at: record.signed_at,
        content: record.content as unknown as AnamneseEsteticaContent,
      }));
    },
    enabled: !!patientId && !!clinicId,
  });

  return {
    current: currentQuery.data || null,
    history: historyQuery.data || [],
    loading: currentQuery.isLoading || historyQuery.isLoading,
    error: currentQuery.error || historyQuery.error,
    save: rejectLegacyEsteticaWrite,
    isReadOnly: true as const,
    isSaving: false,
    isCurrentSigned: !!currentQuery.data?.signed_at,
    currentVersion: currentQuery.data?.content?.versao || 0,
    totalVersions: historyQuery.data?.length || 0,
  };
}

// Valores padrão para nova anamnese
export function getEmptyAnamneseEstetica(): Omit<AnamneseEsteticaContent, 'versao' | 'versao_anterior_id'> {
  return {
    queixa_principal: '',
    procedimentos_anteriores: '',
    tem_procedimentos_anteriores: false,
    medicamentos_em_uso: '',
    usa_medicamentos: false,
    alergias: '',
    tem_alergias: false,
    intercorrencias_previas: '',
    teve_intercorrencias: false,
    expectativas_paciente: '',
    observacoes_gerais: '',
  };
}
