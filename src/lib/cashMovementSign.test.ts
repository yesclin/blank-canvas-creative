import { describe, expect, it } from "vitest";
import { signedCashMovementAmount, summarizeCashMovements } from "./cashMovementSign";

describe("sinais compartilhados de caixa", () => {
  it.each([
    ["entrada", 100], ["recebimento", 100], ["saida", -100], ["despesa", -100],
    ["pagamento", -100], ["sangria", -100], ["suprimento", 100],
  ])("%s aplica o sinal correto", (movement_type, expected) => {
    expect(signedCashMovementAmount({ movement_type, amount: 100 })).toBe(expected);
    expect(summarizeCashMovements(50, [{ movement_type, amount: 100 }]).expected).toBe(50 + expected);
  });

  it("preserva ajuste negativo sem inverter seu sinal", () => {
    expect(signedCashMovementAmount({ movement_type: "ajuste", amount: -15 })).toBe(-15);
  });

  it("reconcilia o saldo com os valores individuais e subtotais usados nas duas telas", () => {
    const movements = [
      { movement_type: "entrada", amount: 200 }, { movement_type: "saida", amount: 20 },
      { movement_type: "despesa", amount: 30 }, { movement_type: "pagamento", amount: 40 },
      { movement_type: "sangria", amount: 50 }, { movement_type: "suprimento", amount: 100 },
      { movement_type: "ajuste", amount: -10 },
    ];
    const summary = summarizeCashMovements(50, movements);
    expect(summary).toEqual({ opening: 50, entradas: 300, saidas: 150, expected: 200 });
    expect(50 + movements.reduce((total, m) => total + signedCashMovementAmount(m), 0)).toBe(summary.expected);
  });

  it("mantém saldo inicial quando não há movimentos", () => {
    expect(summarizeCashMovements(50, []).expected).toBe(50);
  });
});