import type { Json } from '@/integrations/supabase/types';

export const LEGACY_ESTETICA_READ_ONLY_MESSAGE = 'Registro estético legado disponível apenas para consulta. Use a aba Anamnese para novos registros.';

export function rejectLegacyEsteticaWrite(..._args: unknown[]): Promise<never> {
  return Promise.reject(new Error(LEGACY_ESTETICA_READ_ONLY_MESSAGE));
}

export interface EsteticaClinicalReadRow {
  id: string;
  clinic_id: string;
  patient_id: string;
  professional_id: string;
  appointment_id: string | null;
  created_at: string;
  status: string;
  content: Json | null;
  evolution_type: string | null;
  professionals?: { full_name: string } | null;
  source?: 'clinical_evolutions' | 'anamnesis_records';
  title?: string;
}

export interface EsteticaAnamnesisReadRow extends Omit<EsteticaClinicalReadRow, 'content' | 'evolution_type'> {
  responses: Json | null;
  data: Json;
  anamnesis_templates?: { name: string; template_type: string | null } | null;
}

export function clinicalContent(value: Json | null): Record<string, Json | undefined> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function canonicalContent(value: Json | null): string {
  const ignored = new Set(['versao', 'versao_anterior_id', 'legacy_evolution_id', 'legacy_record_id']);
  const normalize = (item: Json | undefined): unknown => {
    if (Array.isArray(item)) return item.map(normalize);
    if (item && typeof item === 'object') {
      return Object.fromEntries(Object.keys(item).filter(key => !ignored.has(key)).sort().map(key => [key, normalize(item[key])]));
    }
    return item;
  };
  return JSON.stringify(normalize(value));
}

/** Only explicit references or identical clinical content in the same encounter
 * establish a counterpart. A shared date/appointment alone is not evidence.
 * Originals and distinct versions are never changed or discarded.
 */
export function mergeEsteticaAnamnesisSources(
  legacy: EsteticaClinicalReadRow[],
  current: EsteticaAnamnesisReadRow[],
): EsteticaClinicalReadRow[] {
  const newRows = current.map(record => {
    const responses = clinicalContent(record.responses);
    const content = Object.keys(responses).length ? record.responses : record.data;
    const template = record.anamnesis_templates;
    return {
      ...record,
      content,
      evolution_type: template?.template_type === 'anamnese_pele_avaliacao' ? 'avaliacao_estetica' : 'anamnese_estetica',
      source: 'anamnesis_records' as const,
      title: template?.name || 'Anamnese Estética',
    };
  });
  const retainedLegacy = legacy.filter(old => {
    if (!['anamnese_estetica', 'avaliacao_estetica'].includes(old.evolution_type || '')) return true;
    return !newRows.some(record => {
      if (old.clinic_id !== record.clinic_id || old.patient_id !== record.patient_id) return false;
      const metadata = { ...clinicalContent(record.data), ...clinicalContent(record.responses) };
      if (record.id === old.id || metadata.legacy_evolution_id === old.id || metadata.legacy_record_id === old.id) return true;
      const sameEncounter = old.appointment_id && old.appointment_id === record.appointment_id;
      const sameUnlinkedInstant = !old.appointment_id && !record.appointment_id && old.created_at === record.created_at;
      return Boolean((sameEncounter || sameUnlinkedInstant) && old.professional_id === record.professional_id
        && old.evolution_type === record.evolution_type
        && Object.keys(clinicalContent(old.content)).some(key => !['versao', 'versao_anterior_id'].includes(key))
        && canonicalContent(old.content) === canonicalContent(record.content));
    });
  }).map(record => ({ ...record, source: 'clinical_evolutions' as const }));
  return [...retainedLegacy, ...newRows].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

export function summarizeEsteticaAnamneses(rows: EsteticaClinicalReadRow[]) {
  const anamneses = rows.filter(row => ['anamnese_estetica', 'avaliacao_estetica'].includes(row.evolution_type || ''));
  // Prefer the current source even when a retained, unrelated legacy version is newer.
  const latest = anamneses.find(row => row.source === 'anamnesis_records') || anamneses[0];
  return {
    total_anamneses: anamneses.length,
    ultima_anamnese: latest ? {
      id: latest.id, title: latest.title || (latest.evolution_type === 'avaliacao_estetica' ? 'Avaliação Estética' : 'Anamnese Estética'),
      date: latest.created_at, status: latest.status,
      source: latest.source || 'clinical_evolutions',
      queixa_principal: typeof clinicalContent(latest.content).queixa_principal === 'string'
        ? String(clinicalContent(latest.content).queixa_principal) : null,
    } : null,
  };
}