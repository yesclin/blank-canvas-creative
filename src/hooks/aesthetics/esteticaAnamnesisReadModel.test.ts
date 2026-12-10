import { describe, expect, it } from 'vitest';
import { mergeEsteticaAnamnesisSources, summarizeEsteticaAnamneses, rejectLegacyEsteticaWrite, type EsteticaClinicalReadRow, type EsteticaAnamnesisReadRow } from './esteticaAnamnesisReadModel';

export const legacyFixture: EsteticaClinicalReadRow = {
  id: 'legacy-1', clinic_id: 'clinic-a', patient_id: 'patient-a', professional_id: 'professional-a',
  appointment_id: 'appointment-a', created_at: '2026-12-01T10:00:00Z', status: 'signed',
  evolution_type: 'anamnese_estetica', content: { queixa_principal: 'Acne', versao: 1 },
};
export const currentFixture: EsteticaAnamnesisReadRow = {
  id: 'new-1', clinic_id: 'clinic-a', patient_id: 'patient-a', professional_id: 'professional-a',
  appointment_id: 'appointment-a', created_at: '2026-12-02T10:00:00Z', status: 'assinado',
  responses: { queixa_principal: 'Acne' }, data: { queixa_principal: 'Acne' },
  anamnesis_templates: { name: 'Anamnese Estética Facial', template_type: 'anamnese_estetica_facial' },
};

describe('correlação de anamnese estética sem alterar originais', () => {
  it('prioriza a fonte nova quando há conteúdo idêntico no mesmo atendimento', () => {
    const original = structuredClone(legacyFixture);
    const rows = mergeEsteticaAnamnesisSources([legacyFixture], [currentFixture]);
    expect(rows.map(row => row.id)).toEqual(['new-1']);
    expect(rows[0].source).toBe('anamnesis_records');
    expect(legacyFixture).toEqual(original);
  });
  it('prioriza vínculo explícito mesmo quando o conteúdo foi corrigido na fonte nova', () => {
    const rows = mergeEsteticaAnamnesisSources([legacyFixture], [{ ...currentFixture, responses: { queixa_principal: 'Rosácea', legacy_evolution_id: 'legacy-1' } }]);
    expect(rows.map(row => row.id)).toEqual(['new-1']);
  });
  it('não confunde dados divergentes apenas porque têm o mesmo atendimento', () => {
    expect(mergeEsteticaAnamnesisSources([legacyFixture], [{ ...currentFixture, responses: { queixa_principal: 'Rosácea' } }])).toHaveLength(2);
  });
  it('não correlaciona registros de clínicas diferentes', () => {
    expect(mergeEsteticaAnamnesisSources([legacyFixture], [{ ...currentFixture, clinic_id: 'clinic-b' }])).toHaveLength(2);
  });
  it('não correlaciona registros de pacientes diferentes', () => {
    expect(mergeEsteticaAnamnesisSources([legacyFixture], [{ ...currentFixture, patient_id: 'patient-b' }])).toHaveLength(2);
  });
  it('preserva anamneses de atendimentos distintos', () => {
    expect(mergeEsteticaAnamnesisSources([legacyFixture], [{ ...currentFixture, appointment_id: 'appointment-b' }])).toHaveLength(2);
  });
  it('preserva evoluções clínicas comuns', () => {
    const rows = mergeEsteticaAnamnesisSources([{ ...legacyFixture, evolution_type: 'evolucao_estetica' }], [currentFixture]);
    expect(rows).toHaveLength(2);
    expect(summarizeEsteticaAnamneses(rows).total_anamneses).toBe(1);
  });
  it('mantém a leitura do histórico quando só há legado', () => {
    const summary = summarizeEsteticaAnamneses(mergeEsteticaAnamnesisSources([legacyFixture], []));
    expect(summary.total_anamneses).toBe(1);
    expect(summary.ultima_anamnese?.id).toBe('legacy-1');
  });
  it('mostra a anamnese atual sem legado e usa data quando responses está vazio', () => {
    const rows = mergeEsteticaAnamnesisSources([], [{ ...currentFixture, responses: {} }]);
    expect(summarizeEsteticaAnamneses(rows).ultima_anamnese?.queixa_principal).toBe('Acne');
  });
  it('não deduplica versões novas distintas', () => {
    const rows = mergeEsteticaAnamnesisSources([legacyFixture], [currentFixture, { ...currentFixture, id: 'new-2' }]);
    expect(rows.map(row => row.id)).toEqual(['new-1', 'new-2']);
  });
  it('recusa qualquer tentativa de gravar por um editor legado', async () => {
    await expect(rejectLegacyEsteticaWrite({ queixa_principal: 'Nova' })).rejects.toThrow('apenas para consulta');
  });
  it('correlaciona a avaliação legada ao modelo novo de avaliação', () => {
    const rows = mergeEsteticaAnamnesisSources([{ ...legacyFixture, evolution_type: 'avaliacao_estetica' }], [{ ...currentFixture,
      anamnesis_templates: { name: 'Anamnese Pele e Avaliação Facial', template_type: 'anamnese_pele_avaliacao' } }]);
    expect(rows.map(row => row.id)).toEqual(['new-1']);
    expect(rows[0].evolution_type).toBe('avaliacao_estetica');
  });
  it('não confunde anamnese e avaliação sem vínculo explícito', () => {
    expect(mergeEsteticaAnamnesisSources([{ ...legacyFixture, evolution_type: 'avaliacao_estetica' }], [currentFixture])).toHaveLength(2);
  });
  it('não esconde um legado vazio ou sem correlação comprovável', () => {
    expect(mergeEsteticaAnamnesisSources([{ ...legacyFixture, content: { versao: 1 } }], [{ ...currentFixture, responses: {}, data: {} }])).toHaveLength(2);
  });
  it('a Visão Geral prioriza a fonte nova mesmo com legado distinto mais recente', () => {
    const rows = mergeEsteticaAnamnesisSources([{ ...legacyFixture, created_at: '2026-12-03T10:00:00Z', content: { queixa_principal: 'Outra queixa' } }], [currentFixture]);
    expect(summarizeEsteticaAnamneses(rows).ultima_anamnese?.id).toBe('new-1');
  });
});