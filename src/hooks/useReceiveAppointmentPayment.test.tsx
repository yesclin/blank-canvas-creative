import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { supabase } from "@/integrations/supabase/client";
import { generateAppointmentCommission } from "@/services/finance/appointmentCharges";
import { useReceiveAppointmentPayment, type ReceivePaymentInput } from "./useReceiveAppointmentPayment";

vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: vi.fn(), from: vi.fn() } }));
vi.mock("@/services/finance/appointmentCharges", () => ({
  validateChargeAmount: vi.fn(async () => ({ ok: true })),
  validateInstallments: vi.fn(async () => ({ ok: true })),
  generateAppointmentCommission: vi.fn(async () => "commission-1"),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const input: ReceivePaymentInput = {
  appointmentId: "appointment-1", clinicId: "clinic-1", patientId: "patient-1",
  professionalId: "professional-1", patientName: "Teste", appointmentType: "consulta",
  amountExpected: 200, amountReceivedBefore: 0, amountToReceive: 60,
  paymentMethodId: "method-1", paymentMethodCode: "pix", transactionDate: "2026-12-10",
  createFinanceTransaction: true,
};
function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>{children}</QueryClientProvider>;
}
describe("recebimento transacional do agendamento", () => {
  beforeEach(() => vi.clearAllMocks());

  it("usa uma única RPC e passa o vínculo confirmado para a comissão existente", async () => {
    vi.mocked(supabase.rpc).mockResolvedValueOnce({ data: {
      newPaymentStatus: "parcial", newAmountReceived: 60, newAmountDue: 140, financeTransactionId: "transaction-1",
    }, error: null } as never);
    const { result } = renderHook(useReceiveAppointmentPayment, { wrapper });
    await act(async () => {
      expect(await result.current.mutateAsync(input)).toEqual({ newPaymentStatus: "parcial", newAmountReceived: 60, newAmountDue: 140 });
    });
    expect(supabase.rpc).toHaveBeenCalledExactlyOnceWith("receive_appointment_payment", { p_input: input });
    expect(supabase.from).not.toHaveBeenCalled();
    expect(generateAppointmentCommission).toHaveBeenCalledWith("appointment-1", "on_payment", { transactionId: "transaction-1", receivedAmount: 60 });
  });

  it("propaga falha de caixa e não executa comissão nem gravações soltas", async () => {
    vi.mocked(supabase.rpc).mockResolvedValueOnce({ data: null, error: { message: "Abra seu caixa antes de registrar o recebimento ou a baixa de pagamento." } } as never);
    const { result } = renderHook(useReceiveAppointmentPayment, { wrapper });
    await act(async () => {
      await expect(result.current.mutateAsync(input)).rejects.toThrow("Abra seu caixa");
    });
    expect(generateAppointmentCommission).not.toHaveBeenCalled();
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("recusa valor não positivo antes de chamar a transação", async () => {
    const { result } = renderHook(useReceiveAppointmentPayment, { wrapper });
    await act(async () => {
      await expect(result.current.mutateAsync({ ...input, amountToReceive: 0 })).rejects.toThrow("Valor deve ser maior que zero");
    });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
});