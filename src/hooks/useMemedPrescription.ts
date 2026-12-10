import { useCallback, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { withTimeout } from '@/lib/asyncTimeout';
import {
  MemedPrescriptionError,
  openMemedPrescriptionModule,
  type MemedPatient,
} from '@/lib/memedPrescription';

type MemedAction = 'eligibility' | 'sync' | 'token';
type Availability =
  | { status: 'ready'; linked: boolean }
  | { status: 'incomplete'; missingFields: string[] }
  | { status: 'disabled' };

interface EligibilityResponse {
  eligible?: boolean;
  linked?: boolean;
  missing_fields?: string[];
}

interface TokenResponse {
  token?: string;
  environment?: string;
}

const MISSING_FIELD_LABELS: Record<string, string> = {
  full_name: 'Nome',
  council: 'Conselho',
  registration_number: 'Número do conselho',
  council_state: 'UF do conselho',
  cpf: 'CPF',
  birth_date: 'Data de nascimento',
};

export function getMemedMissingFieldLabel(field: string): string {
  return MISSING_FIELD_LABELS[field] ?? field;
}

export function getMemedErrorMessage(code: string | null | undefined): string {
  switch (code) {
    case 'MEMED_DISABLED':
      return 'A prescrição digital ainda não está disponível para esta clínica.';
    case 'MEMED_NOT_CONFIGURED':
      return 'A prescrição digital ainda não está configurada. Avise o administrador da clínica.';
    case 'PROFESSIONAL_INCOMPLETE':
      return 'Complete o cadastro profissional antes de abrir a prescrição digital.';
    case 'LINK_NOT_FOUND':
      return 'O prescritor ainda não foi sincronizado. Tente novamente.';
    case 'rate_limited':
      return 'Muitas tentativas. Aguarde um pouco antes de tentar novamente.';
    case 'UNAUTHENTICATED':
      return 'Sua sessão expirou. Entre novamente para continuar.';
    case 'FORBIDDEN':
      return 'Você não tem permissão para usar a prescrição digital.';
    case 'MEMED_TIMEOUT':
    case 'MEMED_UNAVAILABLE':
    case 'service_unavailable':
      return 'A prescrição digital está temporariamente indisponível. Tente novamente em instantes.';
    default:
      return 'Não foi possível abrir a prescrição digital agora. Tente novamente.';
  }
}

async function readFunctionError(error: unknown): Promise<{ code: string; message: string }> {
  const context = (error as { context?: Response } | null)?.context;
  if (context && typeof context.json === 'function') {
    try {
      const body = await context.json() as { code?: string; error?: string };
      const code = body.code ?? 'MEMED_ERROR';
      return { code, message: getMemedErrorMessage(code) };
    } catch {
      // Resposta sem JSON: usa mensagem genérica, sem expor detalhes técnicos.
    }
  }
  return { code: 'MEMED_UNAVAILABLE', message: getMemedErrorMessage('MEMED_UNAVAILABLE') };
}

async function invokeMemed<T>(action: MemedAction, professionalId: string): Promise<T> {
  try {
    const { data, error } = await withTimeout<{
      data: ({ error?: string; code?: string } & T) | null;
      error: unknown;
    }>(
      supabase.functions.invoke('memed-prescriber', {
        body: { action, professional_id: professionalId },
      }),
      20_000,
      'A prescrição digital demorou para responder.',
    );
    if (error) {
      const parsed = await readFunctionError(error);
      throw new MemedPrescriptionError(parsed.code, parsed.message);
    }
    if (data?.error) {
      throw new MemedPrescriptionError(data.code ?? 'MEMED_ERROR', getMemedErrorMessage(data.code));
    }
    return data as T;
  } catch (error) {
    if (error instanceof MemedPrescriptionError) throw error;
    throw new MemedPrescriptionError('MEMED_UNAVAILABLE', getMemedErrorMessage('MEMED_UNAVAILABLE'));
  }
}

export function useMemedPrescription(params: {
  professionalId: string | null;
  patient: MemedPatient | null;
  enabled: boolean;
}) {
  const { professionalId, patient, enabled } = params;
  const queryClient = useQueryClient();
  const [opening, setOpening] = useState(false);
  const [operationError, setOperationError] = useState<string | null>(null);
  const queryKey = useMemo(() => ['memed-eligibility', professionalId] as const, [professionalId]);

  const eligibilityQuery = useQuery<Availability>({
    queryKey,
    enabled: enabled && Boolean(professionalId),
    staleTime: 60_000,
    gcTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async (): Promise<Availability> => {
      try {
        const data = await invokeMemed<EligibilityResponse>('eligibility', professionalId!);
        if (!data.eligible) {
          return { status: 'incomplete', missingFields: data.missing_fields ?? [] };
        }
        return { status: 'ready', linked: data.linked === true };
      } catch (error) {
        if (error instanceof MemedPrescriptionError && error.code === 'MEMED_DISABLED') {
          return { status: 'disabled' };
        }
        throw error;
      }
    },
  });

  const openPrescription = useCallback(async () => {
    const availability = eligibilityQuery.data;
    if (!professionalId || !patient || availability?.status !== 'ready' || opening) return;

    setOpening(true);
    setOperationError(null);
    try {
      if (!availability.linked) {
        const synced = await invokeMemed<{ linked?: boolean }>('sync', professionalId);
        if (!synced.linked) {
          throw new MemedPrescriptionError('LINK_SAVE_FAILED', getMemedErrorMessage('LINK_SAVE_FAILED'));
        }
        queryClient.setQueryData<Availability>(queryKey, { status: 'ready', linked: true });
      }

      // Token novo a cada atendimento; não é salvo em React Query, storage ou auditoria.
      const tokenData = await invokeMemed<TokenResponse>('token', professionalId);
      if (!tokenData.token || !tokenData.environment) {
        throw new MemedPrescriptionError('MEMED_TOKEN_ERROR', getMemedErrorMessage('MEMED_TOKEN_ERROR'));
      }
      await openMemedPrescriptionModule({
        token: tokenData.token,
        environment: tokenData.environment,
        professionalId,
        patient,
      });
    } catch (error) {
      const code = error instanceof MemedPrescriptionError ? error.code : 'MEMED_ERROR';
      const message = error instanceof MemedPrescriptionError && !['MEMED_ERROR', 'MEMED_UNAVAILABLE'].includes(code)
        ? error.message
        : getMemedErrorMessage(code);
      setOperationError(message);
      toast.error(message);
    } finally {
      setOpening(false);
    }
  }, [eligibilityQuery.data, opening, patient, professionalId, queryClient, queryKey]);

  return {
    availability: eligibilityQuery.data,
    checking: eligibilityQuery.isLoading,
    availabilityError: eligibilityQuery.error instanceof Error
      ? getMemedErrorMessage((eligibilityQuery.error as MemedPrescriptionError).code)
      : null,
    operationError,
    opening,
    openPrescription,
    retryAvailability: eligibilityQuery.refetch,
  };
}
