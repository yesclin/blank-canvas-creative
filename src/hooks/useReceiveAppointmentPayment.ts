import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { generateAppointmentCommission, validateChargeAmount, validateInstallments } from "@/services/finance/appointmentCharges";

export interface ReceivePaymentInput {
  appointmentId: string;
  clinicId: string;
  patientId: string;
  professionalId: string;
  patientName: string;
  appointmentType: string;
  amountExpected: number;
  amountReceivedBefore: number;
  amountToReceive: number;
  paymentMethodId: string;
  paymentMethodCode: string;
  transactionDate: string;
  notes?: string;
  createFinanceTransaction: boolean;
  installments?: number;
  authorizationCode?: string;
  dueDate?: string;
}

export function useReceiveAppointmentPayment() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: ReceivePaymentInput) => {
      const { appointmentId, amountToReceive, paymentMethodId, installments = 1 } = input;
      if (amountToReceive <= 0) throw new Error("Valor deve ser maior que zero");
      if (!paymentMethodId) throw new Error("Forma de pagamento obrigatória");

      const amtCheck = await validateChargeAmount(appointmentId, amountToReceive);
      if (!amtCheck.ok) throw new Error(amtCheck.reason || "Valor não permitido pelo procedimento");
      const instCheck = await validateInstallments(appointmentId, installments);
      if (!instCheck.ok) throw new Error(instCheck.reason || "Parcelamento não permitido");

      // Agendamento, lançamento financeiro e caixa são gravados na mesma transação.
      const { data, error } = await supabase.rpc("receive_appointment_payment", { p_input: { ...input } });
      if (error) throw new Error(error.message);
      const result = data as {
        newPaymentStatus: string; newAmountReceived: number; newAmountDue: number;
        financeTransactionId: string | null;
      } | null;
      if (!result) throw new Error("Não foi possível confirmar o recebimento.");
      const { newPaymentStatus, newAmountReceived, newAmountDue, financeTransactionId } = result;

      // Fase 4 — comissão on_payment (idempotente)
      try {
        await generateAppointmentCommission(appointmentId, "on_payment", {
          transactionId: financeTransactionId,
          receivedAmount: newAmountReceived,
        });
      } catch (e) {
        console.warn("commission on_payment:", e);
      }

      return { newPaymentStatus, newAmountReceived, newAmountDue };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["appointments"] });
      queryClient.invalidateQueries({ queryKey: ["agenda"] });
      queryClient.invalidateQueries({ queryKey: ["finance"] });
      queryClient.invalidateQueries({ queryKey: ["finance-transactions"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["appointment-payments"] });
      queryClient.invalidateQueries({ queryKey: ["finance", "cash"] });
      toast.success("Pagamento registrado com sucesso");
    },
    onError: (error: Error) => {
      toast.error(error.message);
    },
  });
}
