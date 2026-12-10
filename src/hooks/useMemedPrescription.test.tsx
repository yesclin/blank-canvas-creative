import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/integrations/supabase/client';
import { openMemedPrescriptionModule } from '@/lib/memedPrescription';
import { useMemedPrescription } from './useMemedPrescription';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { functions: { invoke: vi.fn() } },
}));

vi.mock('@/lib/memedPrescription', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/memedPrescription')>();
  return { ...actual, openMemedPrescriptionModule: vi.fn(async () => undefined) };
});

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

const invoke = vi.mocked(supabase.functions.invoke);
const openModule = vi.mocked(openMemedPrescriptionModule);
const patient = {
  id: 'patient-1',
  full_name: 'Paciente Teste',
  birth_date: '1990-01-02',
  gender: 'F',
  cpf: null,
  phone: null,
  email: null,
};

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function functionError(code: string) {
  return {
    context: new Response(JSON.stringify({ code, error: code }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    }),
  };
}

describe('useMemedPrescription', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reports a disabled clinic without syncing or requesting a token', async () => {
    invoke.mockResolvedValueOnce({ data: null, error: functionError('MEMED_DISABLED') });
    const { result } = renderHook(
      () => useMemedPrescription({ professionalId: 'professional-1', patient, enabled: true }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.availability).toEqual({ status: 'disabled' }));
    await act(async () => { await result.current.openPrescription(); });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('memed-prescriber', {
      body: { action: 'eligibility', professional_id: 'professional-1' },
    });
    expect(openModule).not.toHaveBeenCalled();
  });

  it('shows the required professional fields without calling the external integration', async () => {
    invoke.mockResolvedValueOnce({
      data: { eligible: false, linked: false, missing_fields: ['cpf', 'council_state'] },
      error: null,
    });
    const { result } = renderHook(
      () => useMemedPrescription({ professionalId: 'professional-1', patient, enabled: true }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.availability).toEqual({
      status: 'incomplete',
      missingFields: ['cpf', 'council_state'],
    }));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(openModule).not.toHaveBeenCalled();
  });

  it('syncs an eligible prescriber, gets a fresh token and opens homologation', async () => {
    invoke
      .mockResolvedValueOnce({ data: { eligible: true, linked: false, missing_fields: [] }, error: null })
      .mockResolvedValueOnce({ data: { linked: true, status: 'active' }, error: null })
      .mockResolvedValueOnce({ data: { token: 'ephemeral-test-token', environment: 'homologacao' }, error: null });

    const { result } = renderHook(
      () => useMemedPrescription({ professionalId: 'professional-1', patient, enabled: true }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.availability).toEqual({ status: 'ready', linked: false }));
    await act(async () => { await result.current.openPrescription(); });

    expect(invoke.mock.calls.map(([, options]) => options.body.action)).toEqual([
      'eligibility',
      'sync',
      'token',
    ]);
    expect(openModule).toHaveBeenCalledWith({
      token: 'ephemeral-test-token',
      environment: 'homologacao',
      professionalId: 'professional-1',
      patient,
    });
  });

  it('does not sync again when the prescriber is already linked', async () => {
    invoke
      .mockResolvedValueOnce({ data: { eligible: true, linked: true, missing_fields: [] }, error: null })
      .mockResolvedValueOnce({ data: { token: 'ephemeral-test-token', environment: 'homologacao' }, error: null });

    const { result } = renderHook(
      () => useMemedPrescription({ professionalId: 'professional-1', patient, enabled: true }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.availability).toEqual({ status: 'ready', linked: true }));
    await act(async () => { await result.current.openPrescription(); });

    expect(invoke.mock.calls.map(([, options]) => options.body.action)).toEqual(['eligibility', 'token']);
    expect(openModule).toHaveBeenCalledTimes(1);
  });

  it('does not invoke the backend when the prescription tab is read-only', () => {
    renderHook(
      () => useMemedPrescription({ professionalId: 'professional-1', patient, enabled: false }),
      { wrapper },
    );
    expect(invoke).not.toHaveBeenCalled();
  });
});
