/**
 * ESTÉTICA - Avaliação Estética Facial
 * 
 * Leitura apenas da avaliação estética facial legada.
 * Registra: avaliação facial geral, simetria, qualidade da pele,
 * flacidez, volume, linhas/rugas, observações técnicas.
 */

import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { rejectLegacyEsteticaWrite } from './esteticaAnamnesisReadModel';

// Escalas de avaliação
export const ESCALA_INTENSIDADE = [
  { value: 'ausente', label: 'Ausente' },
  { value: 'leve', label: 'Leve' },
  { value: 'moderado', label: 'Moderado' },
  { value: 'acentuado', label: 'Acentuado' },
  { value: 'severo', label: 'Severo' },
];

export const ESCALA_QUALIDADE_PELE = [
  { value: 'excelente', label: 'Excelente' },
  { value: 'boa', label: 'Boa' },
  { value: 'regular', label: 'Regular' },
  { value: 'comprometida', label: 'Comprometida' },
  { value: 'muito_comprometida', label: 'Muito Comprometida' },
];

export const TIPOS_PELE = [
  { value: 'normal', label: 'Normal' },
  { value: 'oleosa', label: 'Oleosa' },
  { value: 'seca', label: 'Seca' },
  { value: 'mista', label: 'Mista' },
  { value: 'sensivel', label: 'Sensível' },
];

export const REGIOES_FACIAIS = [
  { id: 'testa', label: 'Testa' },
  { id: 'glabela', label: 'Glabela' },
  { id: 'periorbital', label: 'Periorbital (Olhos)' },
  { id: 'malar', label: 'Malar (Maçãs)' },
  { id: 'nariz', label: 'Nariz' },
  { id: 'sulco_nasogeniano', label: 'Sulco Nasogeniano' },
  { id: 'labios', label: 'Lábios' },
  { id: 'perioral', label: 'Perioral' },
  { id: 'mento', label: 'Mento (Queixo)' },
  { id: 'mandibula', label: 'Mandíbula' },
  { id: 'pescoco', label: 'Pescoço' },
];

// Estrutura do conteúdo da avaliação
export interface AvaliacaoEsteticaContent {
  // Avaliação facial geral
  impressao_geral: string;
  tipo_pele: string;
  qualidade_pele: string;
  
  // Simetria
  simetria_avaliacao: string;
  assimetrias_identificadas: string;
  
  // Flacidez por região
  flacidez_facial: string;
  flacidez_regioes: string[];
  flacidez_observacoes: string;
  
  // Volume
  volume_avaliacao: string;
  volume_deficiente_regioes: string[];
  volume_excessivo_regioes: string[];
  volume_observacoes: string;
  
  // Linhas e rugas
  rugas_estaticas: string;
  rugas_dinamicas: string;
  rugas_regioes_afetadas: string[];
  rugas_observacoes: string;
  
  // Outras características
  manchas_pigmentacao: string;
  manchas_observacoes: string;
  poros_dilatados: string;
  cicatrizes_acne: string;
  vasos_visiveis: string;
  
  // Observações técnicas do profissional
  observacoes_tecnicas: string;
  
  // Plano de tratamento sugerido
  sugestao_tratamento: string;
}

export interface AvaliacaoEsteticaRecord {
  id: string;
  patient_id: string;
  clinic_id: string;
  professional_id: string;
  appointment_id: string | null;
  content: AvaliacaoEsteticaContent;
  status: string;
  created_at: string;
  updated_at: string;
}

interface UseAvaliacaoEsteticaDataParams {
  patientId: string | null;
  clinicId: string | null;
  appointmentId?: string | null;
}

export function useAvaliacaoEsteticaData({ 
  patientId, 
  clinicId,
}: UseAvaliacaoEsteticaDataParams) {

  // Buscar avaliação atual (mais recente)
  const currentQuery = useQuery({
    queryKey: ['avaliacao-estetica-current', patientId, clinicId],
    queryFn: async () => {
      if (!patientId || !clinicId) return null;

      const { data, error } = await supabase
        .from('clinical_evolutions')
        .select('*')
        .eq('patient_id', patientId)
        .eq('clinic_id', clinicId)
        .eq('evolution_type', 'avaliacao_estetica')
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
        content: data.content as unknown as AvaliacaoEsteticaContent,
        status: data.status,
        created_at: data.created_at,
        updated_at: data.updated_at,
      } as AvaliacaoEsteticaRecord;
    },
    enabled: !!patientId && !!clinicId,
  });

  // Buscar histórico
  const historyQuery = useQuery({
    queryKey: ['avaliacao-estetica-history', patientId, clinicId],
    queryFn: async () => {
      if (!patientId || !clinicId) return [];

      const { data, error } = await supabase
        .from('clinical_evolutions')
        .select('id, content, created_at, professional_id')
        .eq('patient_id', patientId)
        .eq('clinic_id', clinicId)
        .eq('evolution_type', 'avaliacao_estetica')
        .order('created_at', { ascending: false });

      if (error) throw error;
      
      return data || [];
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
  };
}

// Valores padrão para nova avaliação
export function getEmptyAvaliacaoEstetica(): AvaliacaoEsteticaContent {
  return {
    impressao_geral: '',
    tipo_pele: '',
    qualidade_pele: '',
    simetria_avaliacao: '',
    assimetrias_identificadas: '',
    flacidez_facial: '',
    flacidez_regioes: [],
    flacidez_observacoes: '',
    volume_avaliacao: '',
    volume_deficiente_regioes: [],
    volume_excessivo_regioes: [],
    volume_observacoes: '',
    rugas_estaticas: '',
    rugas_dinamicas: '',
    rugas_regioes_afetadas: [],
    rugas_observacoes: '',
    manchas_pigmentacao: '',
    manchas_observacoes: '',
    poros_dilatados: '',
    cicatrizes_acne: '',
    vasos_visiveis: '',
    observacoes_tecnicas: '',
    sugestao_tratamento: '',
  };
}
