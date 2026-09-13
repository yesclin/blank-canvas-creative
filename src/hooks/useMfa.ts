import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

export type MfaFactor = {
  id: string;
  friendly_name?: string | null;
  factor_type?: string;
  status?: string;
};

export type MfaStatus = {
  /** Existe pelo menos um fator TOTP com status "verified". */
  hasVerifiedFactor: boolean;
  /** Fator TOTP verificado preferencial para o desafio. */
  factorId: string | null;
  currentLevel: string | null;
  nextLevel: string | null;
  /** true quando a sessão atende à política (sem fator OU já em AAL2). */
  satisfied: boolean;
};

type CacheEntry = { userId: string | null; status: MfaStatus; at: number };

const CACHE_TTL_MS = 15_000;
let cache: CacheEntry | null = null;
let inFlight: Promise<MfaStatus> | null = null;

export function clearMfaCache() {
  cache = null;
  inFlight = null;
}

if (typeof window !== "undefined") {
  window.addEventListener("yc:signout", clearMfaCache);
  window.addEventListener("yesclin:identity-changed", clearMfaCache);
}

async function readMfaStatus(): Promise<MfaStatus> {
  const [factorsResult, aalResult] = await Promise.all([
    supabase.auth.mfa.listFactors(),
    supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
  ]);

  const totp = ((factorsResult.data?.totp ?? []) as MfaFactor[]).filter((f) => f.status === "verified");
  const currentLevel = aalResult.data?.currentLevel ?? null;
  const nextLevel = aalResult.data?.nextLevel ?? null;
  const hasVerifiedFactor = totp.length > 0;

  return {
    hasVerifiedFactor,
    factorId: totp[0]?.id ?? null,
    currentLevel,
    nextLevel,
    // Fail-closed apenas quando sabemos que há fator verificado e a sessão
    // ainda não subiu para AAL2. Sem fator, o período de carência segue igual.
    satisfied: !hasVerifiedFactor || currentLevel === "aal2",
  };
}

/**
 * Lê o estado de MFA da sessão atual, deduplicando chamadas simultâneas.
 * Nunca é fonte de autorização: as travas AAL2 do backend continuam valendo.
 */
export async function getMfaStatus(options?: { force?: boolean }): Promise<MfaStatus> {
  const { data } = await supabase.auth.getSession();
  const userId = data.session?.user?.id ?? null;

  if (!userId) {
    clearMfaCache();
    return { hasVerifiedFactor: false, factorId: null, currentLevel: null, nextLevel: null, satisfied: true };
  }

  if (options?.force) clearMfaCache();

  if (cache && cache.userId === userId && Date.now() - cache.at < CACHE_TTL_MS) {
    return cache.status;
  }
  if (inFlight) return inFlight;

  inFlight = readMfaStatus()
    .then((status) => {
      cache = { userId, status, at: Date.now() };
      return status;
    })
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
}

/** Cria o challenge e verifica o código de 6 dígitos, elevando a sessão a AAL2. */
export async function verifyMfaCode(factorId: string, code: string): Promise<{ ok: boolean; message?: string }> {
  const challenge = await supabase.auth.mfa.challenge({ factorId });
  if (challenge.error || !challenge.data) {
    return { ok: false, message: challenge.error?.message ?? "Não foi possível iniciar a verificação." };
  }
  const { error } = await supabase.auth.mfa.verify({
    factorId,
    challengeId: challenge.data.id,
    code: code.trim(),
  });
  if (error) {
    return { ok: false, message: "Código inválido. Gere um novo código no app autenticador." };
  }
  clearMfaCache();
  const status = await getMfaStatus({ force: true });
  if (!status.satisfied) {
    return { ok: false, message: "Não foi possível concluir a verificação. Tente novamente." };
  }
  return { ok: true };
}

export function useMfaGate(enabled: boolean) {
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [loading, setLoading] = useState(enabled);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await getMfaStatus({ force: true });
      setStatus(next);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!enabled) {
      setStatus(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    void getMfaStatus()
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return { status, loading, refresh };
}
