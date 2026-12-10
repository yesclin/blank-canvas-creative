import { formatDateOnly } from '@/utils/dateUtils';

export const MEMED_PRESCRIPTION_MODULE = 'plataforma.prescricao';
export const MEMED_SCRIPT_ID = 'memed-prescricao-script';
// Esta etapa usa exclusivamente o módulo oficial de homologação.
export const MEMED_HOMOLOGATION_SCRIPT_URL =
  'https://integrations.memed.com.br/modulos/plataforma.sinapse-prescricao/build/sinapse-prescricao.min.js';

export interface MemedPatient {
  id: string;
  full_name: string;
  birth_date?: string | null;
  gender?: string | null;
  phone?: string | null;
  email?: string | null;
  cpf?: string | null;
}

interface MemedModuleEvent {
  name?: string;
  moduleName?: string;
}

interface MemedSinapse {
  event: {
    add: (event: 'core:moduleInit', callback: (module: MemedModuleEvent) => void) => void;
  };
}

interface MemedHub {
  command: {
    send: (module: string, command: 'setPaciente', payload: Record<string, unknown>) => Promise<unknown>;
  };
  module: {
    show: (module: string) => Promise<unknown>;
  };
}

declare global {
  interface Window {
    MdSinapsePrescricao?: MemedSinapse;
    MdHub?: MemedHub;
  }
}

export class MemedPrescriptionError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'MemedPrescriptionError';
  }
}

function onlyDigits(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '');
}

function normalizeGender(value: string | null | undefined): string {
  const gender = (value ?? '').trim().toLocaleLowerCase('pt-BR');
  if (['m', 'masculino', 'male'].includes(gender)) return 'Masculino';
  if (['f', 'feminino', 'female'].includes(gender)) return 'Feminino';
  return 'Não informado';
}

export function buildMemedPatientPayload(patient: MemedPatient): Record<string, unknown> {
  if (!patient.id?.trim() || !patient.full_name?.trim()) {
    throw new MemedPrescriptionError(
      'PATIENT_INCOMPLETE',
      'Os dados básicos do paciente não foram carregados. Recarregue o prontuário antes de continuar.',
    );
  }

  const cpf = onlyDigits(patient.cpf);
  const birthDate = patient.birth_date ? formatDateOnly(patient.birth_date) : '';

  return {
    // Prefixo estável de homologação + UUID do paciente: evita recadastro a cada atendimento.
    idExterno: `yesclin-homologacao-${patient.id}`,
    nome: patient.full_name.trim(),
    sexo: normalizeGender(patient.gender),
    ...(cpf.length === 11 ? { cpf } : {}),
    ...(birthDate ? { data_nascimento: birthDate } : {}),
    ...(patient.phone?.trim() ? { telefone: onlyDigits(patient.phone) } : {}),
    ...(patient.email?.trim() ? { email: patient.email.trim() } : {}),
  };
}

export function isMemedHomologationEnvironment(environment: string | null | undefined): boolean {
  const normalized = (environment ?? '')
    .trim()
    .toLocaleLowerCase('pt-BR')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  return ['homologacao', 'integration', 'integrations', 'sandbox', 'test', 'teste'].includes(normalized);
}

let loadedProfessionalId: string | null = null;
let moduleInitialization: Promise<void> | null = null;

function waitForGlobals(timeoutMs = 12_000): Promise<{ sinapse: MemedSinapse; hub: MemedHub }> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const check = () => {
      if (window.MdSinapsePrescricao && window.MdHub) {
        resolve({ sinapse: window.MdSinapsePrescricao, hub: window.MdHub });
        return;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        reject(new MemedPrescriptionError(
          'MEMED_SCRIPT_UNAVAILABLE',
          'Não foi possível carregar a prescrição digital. Verifique sua conexão e tente novamente.',
        ));
        return;
      }
      window.setTimeout(check, 25);
    };
    check();
  });
}

async function initializeMemedModule(token: string, professionalId: string): Promise<void> {
  if (loadedProfessionalId && loadedProfessionalId !== professionalId) {
    throw new MemedPrescriptionError(
      'PRESCRIBER_CHANGED',
      'A prescrição digital já foi iniciada para outro profissional nesta página. Recarregue a página para trocar o prescritor.',
    );
  }
  if (moduleInitialization) return moduleInitialization;

  loadedProfessionalId = professionalId;
  moduleInitialization = (async () => {
    let script = document.getElementById(MEMED_SCRIPT_ID) as HTMLScriptElement | null;
    const alreadyLoaded = Boolean(script && window.MdSinapsePrescricao && window.MdHub);
    if (alreadyLoaded) return;

    if (!script) {
      script = document.createElement('script');
      script.id = MEMED_SCRIPT_ID;
      script.type = 'text/javascript';
      script.async = true;
      script.src = MEMED_HOMOLOGATION_SCRIPT_URL;
      // O token efêmero é exigido pelo módulo oficial; nunca vai para storage ou logs.
      script.setAttribute('data-token', token);
      document.head.appendChild(script);
    }

    const { sinapse } = await waitForGlobals();
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        reject(new MemedPrescriptionError(
          'MEMED_INIT_TIMEOUT',
          'A prescrição digital demorou para iniciar. Tente novamente.',
        ));
      }, 12_000);

      sinapse.event.add('core:moduleInit', (module) => {
        if (module.name !== MEMED_PRESCRIPTION_MODULE) return;
        window.clearTimeout(timeout);
        resolve();
      });
    });
  })().catch((error) => {
    moduleInitialization = null;
    throw error;
  });

  return moduleInitialization;
}

/** Abre o módulo oficial somente depois de configurar o paciente atual. */
export async function openMemedPrescriptionModule(params: {
  token: string;
  environment: string;
  professionalId: string;
  patient: MemedPatient;
}): Promise<void> {
  if (!isMemedHomologationEnvironment(params.environment)) {
    throw new MemedPrescriptionError(
      'UNSUPPORTED_ENVIRONMENT',
      'A prescrição digital está liberada somente no ambiente de homologação.',
    );
  }
  const patientPayload = buildMemedPatientPayload(params.patient);
  await initializeMemedModule(params.token, params.professionalId);

  const hub = window.MdHub;
  if (!hub) {
    throw new MemedPrescriptionError(
      'MEMED_SCRIPT_UNAVAILABLE',
      'A prescrição digital não está disponível no momento. Tente novamente.',
    );
  }
  await hub.command.send(MEMED_PRESCRIPTION_MODULE, 'setPaciente', patientPayload);
  await hub.module.show(MEMED_PRESCRIPTION_MODULE);
}

/** Limpa somente o estado local do adaptador entre testes; não é usado pelo aplicativo. */
export function resetMemedPrescriptionAdapterForTests(): void {
  loadedProfessionalId = null;
  moduleInitialization = null;
  document.getElementById(MEMED_SCRIPT_ID)?.remove();
  delete window.MdHub;
  delete window.MdSinapsePrescricao;
}
