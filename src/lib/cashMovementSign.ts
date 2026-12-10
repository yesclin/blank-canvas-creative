/** Cash only: payment/expense are outflows; adjustments keep their stored sign. */
export const CASH_MOVEMENT_SIGNS: Readonly<Record<string, 1 | -1>> = Object.freeze({
  entrada: 1,
  recebimento: 1,
  suprimento: 1,
  saida: -1,
  despesa: -1,
  pagamento: -1,
  sangria: -1,
  ajuste: 1,
  abertura: 1,
  fechamento: 1,
});

export interface CashBalanceMovement {
  movement_type: string;
  amount: number | string | null;
}

export function signedCashMovementAmount(movement: CashBalanceMovement): number {
  // Preserve the existing fallback for legacy/unknown types.
  const sign = Object.prototype.hasOwnProperty.call(CASH_MOVEMENT_SIGNS, movement.movement_type)
    ? CASH_MOVEMENT_SIGNS[movement.movement_type] : 1;
  return Number(movement.amount || 0) * sign;
}

export function summarizeCashMovements(openingAmount: number | string | null, movements: readonly CashBalanceMovement[]) {
  let entradas = 0;
  let saidas = 0;
  for (const movement of movements) {
    const amount = signedCashMovementAmount(movement);
    if (amount >= 0) entradas += amount;
    else saidas -= amount;
  }
  const opening = Number(openingAmount || 0);
  return { entradas, saidas, opening, expected: opening + entradas - saidas };
}