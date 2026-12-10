import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildMemedPatientPayload,
  isMemedHomologationEnvironment,
  MEMED_HOMOLOGATION_SCRIPT_URL,
  MEMED_PRESCRIPTION_MODULE,
  MEMED_SCRIPT_ID,
  openMemedPrescriptionModule,
  resetMemedPrescriptionAdapterForTests,
} from './memedPrescription';

const patient = {
  id: '7f3c18f2-87cb-4a3f-b0aa-a28f6c97e001',
  full_name: '  Maria da Silva  ',
  birth_date: '1985-03-15',
  gender: 'F',
  phone: '(11) 98765-4321',
  email: ' maria@example.com ',
  cpf: '390.533.447-05',
};

describe('Memed patient payload', () => {
  it('uses a stable homologation ID and the documented patient formats without timezone conversion', () => {
    expect(buildMemedPatientPayload(patient)).toEqual({
      idExterno: 'yesclin-homologacao-7f3c18f2-87cb-4a3f-b0aa-a28f6c97e001',
      nome: 'Maria da Silva',
      sexo: 'Feminino',
      cpf: '39053344705',
      data_nascimento: '15/03/1985',
      telefone: '11987654321',
      email: 'maria@example.com',
    });
  });

  it('omits an invalid CPF and uses the documented gender fallback', () => {
    const payload = buildMemedPatientPayload({ ...patient, cpf: '123', gender: 'outro' });
    expect(payload).not.toHaveProperty('cpf');
    expect(payload.sexo).toBe('Não informado');
  });

  it('does not open with an unidentified patient', () => {
    expect(() => buildMemedPatientPayload({ ...patient, full_name: ' ' })).toThrow(
      'Os dados básicos do paciente não foram carregados.',
    );
  });
});

describe('Memed homologation guard', () => {
  it.each(['homologacao', 'homologação', 'integration', 'integrations', 'sandbox'])(
    'accepts %s',
    (environment) => expect(isMemedHomologationEnvironment(environment)).toBe(true),
  );

  it.each(['production', 'producao', '', null])('rejects %s', (environment) => {
    expect(isMemedHomologationEnvironment(environment)).toBe(false);
  });
});

describe('Memed module opening', () => {
  beforeEach(() => {
    resetMemedPrescriptionAdapterForTests();
  });

  it('sets the current patient before showing the official module and reuses one script', async () => {
    const calls: string[] = [];
    const send = vi.fn(async (_module: string, command: string) => {
      calls.push(command);
      return {};
    });
    const show = vi.fn(async (module: string) => {
      calls.push(`show:${module}`);
      return {};
    });
    window.MdHub = { command: { send }, module: { show } };
    window.MdSinapsePrescricao = { event: { add: vi.fn() } };
    const script = document.createElement('script');
    script.id = MEMED_SCRIPT_ID;
    script.src = MEMED_HOMOLOGATION_SCRIPT_URL;
    document.head.appendChild(script);

    await openMemedPrescriptionModule({
      token: 'ephemeral-test-token',
      environment: 'homologacao',
      professionalId: 'professional-1',
      patient,
    });

    expect(calls).toEqual(['setPaciente', `show:${MEMED_PRESCRIPTION_MODULE}`]);
    expect(send).toHaveBeenCalledWith(
      MEMED_PRESCRIPTION_MODULE,
      'setPaciente',
      expect.objectContaining({ idExterno: `yesclin-homologacao-${patient.id}` }),
    );
    expect(document.querySelectorAll(`#${MEMED_SCRIPT_ID}`)).toHaveLength(1);
  });

  it('never loads the production module when the backend reports production', async () => {
    await expect(openMemedPrescriptionModule({
      token: 'ephemeral-test-token',
      environment: 'production',
      professionalId: 'professional-1',
      patient,
    })).rejects.toThrow('somente no ambiente de homologação');
    expect(document.getElementById(MEMED_SCRIPT_ID)).toBeNull();
  });

  it('injects only the official homologation script and waits for module initialization', async () => {
    let moduleCallback: ((module: { name: string }) => void) | undefined;
    const send = vi.fn(async () => ({}));
    const show = vi.fn(async () => ({}));
    const injectedScripts: HTMLScriptElement[] = [];
    const appendSpy = vi.spyOn(document.head, 'appendChild').mockImplementation((node) => {
      if (node instanceof HTMLScriptElement && node.id === MEMED_SCRIPT_ID) {
        injectedScripts.push(node);
        window.MdSinapsePrescricao = {
          event: {
            add: (_event, callback) => { moduleCallback = callback; },
          },
        };
        window.MdHub = { command: { send }, module: { show } };
        window.setTimeout(() => moduleCallback?.({ name: MEMED_PRESCRIPTION_MODULE }), 50);
      }
      return node;
    });

    try {
      await openMemedPrescriptionModule({
        token: 'ephemeral-test-token',
        environment: 'homologacao',
        professionalId: 'professional-1',
        patient,
      });

      expect(injectedScripts).toHaveLength(1);
      expect(injectedScripts[0].src).toBe(MEMED_HOMOLOGATION_SCRIPT_URL);
      expect(injectedScripts[0].getAttribute('data-token')).toBe('ephemeral-test-token');
      expect(send).toHaveBeenCalledBefore(show);
    } finally {
      appendSpy.mockRestore();
    }
  });

  it('refuses to reuse a loaded module for another prescriber', async () => {
    window.MdHub = {
      command: { send: vi.fn(async () => ({})) },
      module: { show: vi.fn(async () => ({})) },
    };
    window.MdSinapsePrescricao = { event: { add: vi.fn() } };
    const script = document.createElement('script');
    script.id = MEMED_SCRIPT_ID;
    document.head.appendChild(script);

    await openMemedPrescriptionModule({
      token: 'ephemeral-test-token',
      environment: 'homologacao',
      professionalId: 'professional-1',
      patient,
    });
    await expect(openMemedPrescriptionModule({
      token: 'another-ephemeral-test-token',
      environment: 'homologacao',
      professionalId: 'professional-2',
      patient,
    })).rejects.toThrow('outro profissional');
  });
});
