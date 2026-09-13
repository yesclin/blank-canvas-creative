import { ReactNode, useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AppLoadingFallback } from "@/components/app/AppLoadingFallback";
import { MfaChallengeForm } from "@/components/auth/MfaChallengeForm";
import { useAuthIdentity } from "@/hooks/useAuthIdentity";
import { useMfaGate } from "@/hooks/useMfa";
import { completeLocalLogout } from "@/lib/authLifecycle";

/**
 * Trava de segunda etapa nas áreas protegidas.
 *
 * Se a conta tem fator TOTP verificado e a sessão ainda está em AAL1, nada
 * do conteúdo protegido é renderizado — apenas o desafio de 6 dígitos.
 * As travas AAL2 do backend continuam valendo independentemente disto.
 */
export function RequireMfa({ children }: { children: ReactNode }) {
  const { userId, isLoading: authLoading } = useAuthIdentity();
  const queryClient = useQueryClient();
  const { status, loading, refresh } = useMfaGate(Boolean(userId) && !authLoading);

  const handleVerified = useCallback(() => {
    void refresh();
  }, [refresh]);

  const handleCancel = useCallback(() => {
    void completeLocalLogout(queryClient, "mfa-challenge-cancelled");
  }, [queryClient]);

  if (authLoading || !userId) return <>{children}</>;
  if (loading && !status) return <AppLoadingFallback message="Verificando segurança da conta..." />;

  if (status && !status.satisfied && status.factorId) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/30 p-6">
        <MfaChallengeForm factorId={status.factorId} onVerified={handleVerified} onCancel={handleCancel} />
      </div>
    );
  }

  return <>{children}</>;
}
