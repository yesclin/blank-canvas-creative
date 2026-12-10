import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useTimelineEsteticaData } from './useTimelineEsteticaData';
import { useVisaoGeralEsteticaData } from './useVisaoGeralEsteticaData';
import { useAnamneseEsteticaData } from './useAnamneseEsteticaData';
import { useAvaliacaoEsteticaData } from './useAvaliacaoEsteticaData';

const fixture = vi.hoisted(() => ({
  rows: {} as Record<string, Record<string, unknown>[]>,
  filters: [] as Array<{ table: string; key: string; value: unknown }>,
  writes: vi.fn(),
}));
vi.mock('@/hooks/useClinicData', () => ({ useClinicData: () => ({ clinic: { id: 'clinic-a' } }) }));
vi.mock('@/lib/specialtyIdResolver', () => ({ resolveSpecialtyFilterId: async () => 'specialty-estetica' }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  from: (table: string) => {
    const conditions: Array<[string, unknown]> = [];
    let single = false;
    const result = () => {
      const data = (fixture.rows[table] || []).filter(row => conditions.every(([key, value]) => row[key] === value));
      return { data: single ? data[0] || null : data, error: null, count: data.length };
    };
    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: (key: string, value: unknown) => { conditions.push([key, value]); fixture.filters.push({ table, key, value }); return builder; },
      order: () => builder, limit: () => builder, not: () => builder, is: () => builder,
      in: () => builder, contains: () => builder,
      maybeSingle: () => { single = true; return builder; },
      insert: fixture.writes, update: fixture.writes, delete: fixture.writes,
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(result()).then(resolve),
    };
    return builder;
  },
} }));

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  fixture.writes.mockReset(); fixture.filters.length = 0;
  const shared = { clinic_id: 'clinic-a', patient_id: 'patient-a', professional_id: 'professional-a', appointment_id: 'appointment-a', status: 'assinado' };
  fixture.rows = {
    patients: [{ id: 'patient-a', clinic_id: 'clinic-a', full_name: 'Paciente de teste' }],
    clinical_evolutions: [{ ...shared, id: 'legacy-1', created_at: '2026-12-01T10:00:00Z', evolution_type: 'anamnese_estetica', content: { queixa_principal: 'Acne', versao: 1 } }],
    anamnesis_records: [{ ...shared, id: 'new-1', specialty_id: 'specialty-estetica', created_at: '2026-12-02T10:00:00Z', responses: { queixa_principal: 'Acne' }, data: {}, anamnesis_templates: { name: 'Anamnese Estética Facial', template_type: 'anamnese_estetica_facial' } }],
  };
});

describe('leitura nas telas de estética', () => {
  it('Timeline mostra uma anamnese com identidade, respostas e atendimento da fonte nova', async () => {
    const { result } = renderHook(() => useTimelineEsteticaData('patient-a'), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.counts.anamnese).toBe(1);
    expect(result.current.events[0]).toMatchObject({ id: 'new-1', title: 'Anamnese Estética Facial', appointmentId: 'appointment-a', metadata: { queixa_principal: 'Acne', source: 'anamnesis_records' } });
  });
  it('Visão Geral mostra a mesma anamnese atual sem contar duas vezes', async () => {
    const { result } = renderHook(() => useVisaoGeralEsteticaData({ patientId: 'patient-a', clinicId: 'clinic-a' }), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.summary.total_anamneses).toBe(1);
    expect(result.current.summary.total_sessoes).toBe(1);
    expect(result.current.summary.ultima_anamnese).toMatchObject({ id: 'new-1', source: 'anamnesis_records', queixa_principal: 'Acne' });
  });
  it('a consulta nova filtra clínica, paciente e especialidade', async () => {
    fixture.rows.anamnesis_records.push({ ...fixture.rows.anamnesis_records[0], id: 'other-clinic', clinic_id: 'clinic-b' });
    fixture.rows.anamnesis_records.push({ ...fixture.rows.anamnesis_records[0], id: 'other-specialty', specialty_id: 'specialty-psicologia' });
    const { result } = renderHook(() => useTimelineEsteticaData('patient-a'), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.events.map(event => event.id)).toEqual(['new-1']);
    expect(fixture.filters).toEqual(expect.arrayContaining([
      { table: 'anamnesis_records', key: 'clinic_id', value: 'clinic-a' },
      { table: 'anamnesis_records', key: 'patient_id', value: 'patient-a' },
      { table: 'anamnesis_records', key: 'specialty_id', value: 'specialty-estetica' },
    ]));
  });
  it('anamnese legada recusa salvar sem chamar nenhuma escrita', async () => {
    const { result } = renderHook(() => useAnamneseEsteticaData({ patientId: 'patient-a', clinicId: 'clinic-a' }), { wrapper });
    await expect(result.current.save({ queixa_principal: 'Nova' })).rejects.toThrow('apenas para consulta');
    expect(result.current.isReadOnly).toBe(true);
    expect(fixture.writes).not.toHaveBeenCalled();
  });
  it('avaliação legada também recusa salvar sem chamar nenhuma escrita', async () => {
    const { result } = renderHook(() => useAvaliacaoEsteticaData({ patientId: 'patient-a', clinicId: 'clinic-a' }), { wrapper });
    await expect(result.current.save({ impressao_geral: 'Nova' })).rejects.toThrow('apenas para consulta');
    expect(result.current.isReadOnly).toBe(true);
    expect(fixture.writes).not.toHaveBeenCalled();
  });
});