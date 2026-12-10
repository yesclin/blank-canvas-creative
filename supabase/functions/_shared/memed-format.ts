/** Converte a data civil ISO do banco para o contrato oficial da Memed, sem Date/timezone. */
export function formatMemedBirthDate(value: string): string {
  const [year, month, day] = value.slice(0, 10).split("-");
  if (!year || !month || !day) throw new Error("invalid_birth_date");
  return `${day}/${month}/${year}`;
}
