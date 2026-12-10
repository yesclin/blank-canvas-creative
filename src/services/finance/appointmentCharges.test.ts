import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateAppointmentCommission } from "./appointmentCharges";

const mocks = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: mocks.from } }));

describe("comissão de agendamento preservada durante revisão das regras", () => {
  let appointment: Record<string, unknown>;
  let procedure: Record<string, unknown>;
  let inserted: Record<string, unknown> | undefined;
  let existing: { id: string }[];

  beforeEach(() => {
    inserted = undefined;
    existing = [];
    procedure = { price: 200, commission_type: "percent", commission_value: 15, commission_trigger: "on_payment" };
    appointment = {
      id: "appointment-a", clinic_id: "clinic-a", patient_id: "patient-a",
      professional_id: "professional-a", procedure_id: "procedure-a",
      payment_type: "particular", amount_expected: 200, procedures: procedure,
    };
    mocks.from.mockReset();
    mocks.from.mockImplementation((table: string) => {
      const query = {
        select: vi.fn(() => query), eq: vi.fn(() => query), not: vi.fn(() => query),
        limit: vi.fn(async () => ({ data: existing })),
        insert: vi.fn((payload: Record<string, unknown>) => { inserted = payload; return query; }),
        maybeSingle: vi.fn(async () => ({ data: table === "appointments" ? appointment : { id: "entry-a" }, error: null })),
      };
      return query;
    });
  });

  it("mantém 15% de 200 sem ativar uma nova resolução de regras", async () => {
    expect(await generateAppointmentCommission("appointment-a", "on_payment")).toBe("entry-a");
    expect(inserted).toMatchObject({ commission_amount: 30, base_amount: 200, percent_applied: 15, fixed_applied: null });
    expect(mocks.from.mock.calls.map(([table]) => table)).not.toContain("commission_rules");
  });

  it("mantém o valor fixo do procedimento", async () => {
    Object.assign(procedure, { commission_type: "fixed", commission_value: 42.5 });
    await generateAppointmentCommission("appointment-a", "on_payment");
    expect(inserted).toMatchObject({ commission_amount: 42.5, fixed_applied: 42.5, percent_applied: null });
  });

  it("mantém a base efetivamente recebida e o arredondamento", async () => {
    await generateAppointmentCommission("appointment-a", "on_payment", { receivedAmount: 123.45, transactionId: "transaction-a" });
    expect(inserted).toMatchObject({ base_amount: 123.45, received_amount: 123.45, commission_amount: 18.52, transaction_id: "transaction-a" });
  });

  it("mantém o preço de convênio como base sem alterar o cálculo", async () => {
    Object.assign(appointment, { payment_type: "convenio", insurance_id: "insurance-a" });
    procedure.insurance_price = 120;
    await generateAppointmentCommission("appointment-a", "on_payment");
    expect(inserted).toMatchObject({ base_amount: 120, commission_amount: 18, payer_type: "insurance" });
  });

  it("mantém o cálculo atual em atendimento vinculado a pacote", async () => {
    appointment.treatment_package_id = "package-a";
    await generateAppointmentCommission("appointment-a", "on_payment");
    expect(inserted).toMatchObject({ base_amount: 200, commission_amount: 30 });
  });

  it("não cria comissão em fase diferente da configurada", async () => {
    expect(await generateAppointmentCommission("appointment-a", "on_finish")).toBeNull();
    expect(inserted).toBeUndefined();
  });

  it("não cria comissão quando o procedimento não comissiona", async () => {
    procedure.commission_type = "none";
    expect(await generateAppointmentCommission("appointment-a", "on_payment")).toBeNull();
    expect(inserted).toBeUndefined();
  });

  it("preserva a deduplicação sem recalcular uma comissão existente", async () => {
    existing = [{ id: "existing-entry" }];
    expect(await generateAppointmentCommission("appointment-a", "on_payment")).toBe("existing-entry");
    expect(inserted).toBeUndefined();
  });
});