import { BrowserRouter } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useMemedPrescription } from '@/hooks/useMemedPrescription';
import { PrescricoesBlock } from './PrescricoesBlock';

vi.mock('@/hooks/useMemedPrescription', () => ({
  useMemedPrescription: vi.fn(),
  getMemedMissingFieldLabel: (field: string) => ({ cpf: 'CPF', council_state: 'UF do conselho' })[field] ?? field,
}));

const mockUseMemed = vi.mocked(useMemedPrescription);
const openPrescription = vi.fn(async () => undefined);

function mockAvailability(availability: unknown) {
  mockUseMemed.mockReturnValue({
    availability,
    checking: false,
    availabilityError: null,
    operationError: null,
    opening: false,
    openPrescription,
    retryAvailability: vi.fn(),
  } as ReturnType<typeof useMemedPrescription>);
}

function renderBlock() {
  return render(
    <BrowserRouter>
      <PrescricoesBlock
        prescricoes={[]}
        loading={false}
        saving={false}
        canEdit
        professionalId="professional-1"
        patient={{ id: 'patient-1', full_name: 'Paciente Teste' }}
        patientName="Paciente Teste"
        onSave={vi.fn()}
        onSign={vi.fn()}
      />
    </BrowserRouter>,
  );
}

describe('PrescricoesBlock — disponibilidade Memed', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('explains when the clinic is not enabled and offers no opening button', () => {
    mockAvailability({ status: 'disabled' });
    renderBlock();

    expect(screen.getByText('Prescrição digital ainda não disponível')).toBeInTheDocument();
    expect(screen.getByText(/A Memed não foi habilitada para esta clínica/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Abrir prescrição digital' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nova Prescrição' })).toBeEnabled();
  });

  it('opens the digital prescription only in the ready state', () => {
    mockAvailability({ status: 'ready', linked: true });
    renderBlock();

    fireEvent.click(screen.getByRole('button', { name: 'Abrir prescrição digital' }));
    expect(openPrescription).toHaveBeenCalledTimes(1);
  });

  it('links incomplete professional data to the existing profile editor', () => {
    mockAvailability({ status: 'incomplete', missingFields: ['cpf', 'council_state'] });
    renderBlock();

    expect(screen.getByText(/CPF, UF do conselho/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Completar cadastro profissional' })).toHaveAttribute(
      'href',
      '/app/meu-cadastro-profissional',
    );
    expect(screen.queryByRole('button', { name: 'Abrir prescrição digital' })).not.toBeInTheDocument();
  });
});
