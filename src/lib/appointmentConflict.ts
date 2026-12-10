export const APPOINTMENT_CONFLICT_MESSAGE =
  "Este horário acabou de ser ocupado. Por favor, escolha outro.";

export function isAppointmentConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: string; message?: string };
  return candidate.code === "23P01" ||
    candidate.message?.includes("APPOINTMENT_SLOT_OCCUPIED") === true;
}