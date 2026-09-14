/**
 * Guarda central de escrita por status de assinatura da clínica.
 *
 * Regra única (espelha public.clinic_can_mutate no banco):
 * clínicas com assinatura `overdue`, `blocked` ou `canceled` não podem
 * criar, alterar ou excluir dados. Leitura permanece liberada.
 *
 * Usar em TODA Edge Function que escreve dados de clínica, inclusive
 * quando usa service_role — credencial privilegiada não é exceção.
 */
export const CLINIC_WRITE_BLOCKED_MESSAGE =
  "A assinatura desta clínica está em atraso, bloqueada ou cancelada. Alterações de dados estão suspensas até a regularização.";

const BLOCKED_STATUSES = ["overdue", "blocked", "canceled"];

export interface ClinicWriteCheck {
  allowed: boolean;
  status: string | null;
}

// deno-lint-ignore no-explicit-any
export async function checkClinicCanWrite(
  admin: any,
  clinicId: string | null | undefined,
): Promise<ClinicWriteCheck> {
  if (!clinicId) return { allowed: false, status: null };

  const { data, error } = await admin
    .from("clinic_subscriptions")
    .select("status")
    .eq("clinic_id", clinicId)
    .maybeSingle();

  // Sem assinatura registrada = clínica legada, mantém comportamento atual.
  if (error || !data) return { allowed: true, status: null };

  const status = (data.status ?? null) as string | null;
  return { allowed: !status || !BLOCKED_STATUSES.includes(status), status };
}

/**
 * Retorna uma Response 403 pronta quando a clínica não pode escrever,
 * ou null quando a operação pode prosseguir.
 */
// deno-lint-ignore no-explicit-any
export async function guardClinicWrite(
  admin: any,
  clinicId: string | null | undefined,
  corsHeaders: Record<string, string>,
): Promise<Response | null> {
  const { allowed, status } = await checkClinicCanWrite(admin, clinicId);
  if (allowed) return null;

  return new Response(
    JSON.stringify({
      error: CLINIC_WRITE_BLOCKED_MESSAGE,
      code: "CLINIC_WRITE_BLOCKED",
      subscription_status: status,
    }),
    { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
  );
}
