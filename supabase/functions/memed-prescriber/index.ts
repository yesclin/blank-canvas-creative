/**
 * memed-prescriber
 * ---------------------------------------------------------------
 * Única camada que conversa com a API backend da Memed nesta etapa.
 *
 * Escopo desta etapa (infraestrutura apenas):
 *  - eligibility  : valida localmente se o profissional está apto
 *  - link         : consulta o vínculo Memed já existente
 *  - sync         : cadastra/localiza o prescritor na Memed e guarda o ID externo
 *  - token        : obtém o token de prescritor (efêmero, nunca persistido)
 *
 * Regras invioláveis:
 *  - Credenciais Memed só existem como secrets do backend.
 *  - clinic_id NUNCA vem do frontend: é resolvido pelo usuário autenticado.
 *  - CPF/data de nascimento nunca são devolvidos ao frontend.
 *  - Nenhum segredo, token, CPF ou payload completo vai para logs/auditoria.
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { getCorsHeaders } from "../_shared/cors.ts";
import { enforceRateLimits, getClientIp } from "../_shared/rate-limit.ts";
import { guardClinicWrite } from "../_shared/clinic-write-guard.ts";
import { joinMemedApiPath } from "../_shared/memed-url.ts";
import { formatMemedBirthDate } from "../_shared/memed-format.ts";

type Action = "eligibility" | "link" | "sync" | "token";

const MEMED_TIMEOUT_MS = 10_000;
const REQUIRED_ENV = ["MEMED_API_KEY", "MEMED_SECRET_KEY", "MEMED_BASE_URL"] as const;

interface MemedConfig {
  apiKey: string;
  secretKey: string;
  baseUrl: string;
  environment: string;
}

function loadMemedConfig(): { config: MemedConfig | null; missing: string[] } {
  const missing = REQUIRED_ENV.filter((k) => !(Deno.env.get(k) ?? "").trim());
  if (missing.length) return { config: null, missing };
  // Nesta etapa somente homologação é aceita.
  const environment = (Deno.env.get("MEMED_ENVIRONMENT") ?? "homologacao").trim();
  return {
    config: {
      apiKey: Deno.env.get("MEMED_API_KEY")!.trim(),
      secretKey: Deno.env.get("MEMED_SECRET_KEY")!.trim(),
      baseUrl: Deno.env.get("MEMED_BASE_URL")!.trim().replace(/\/+$/, ""),
      environment,
    },
    missing: [],
  };
}

function json(body: unknown, status: number, cors: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

/** Divide full_name em nome/sobrenome apenas no payload (nada muda no banco). */
function splitName(fullName: string): { nome: string; sobrenome: string } {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length <= 1) return { nome: parts[0] ?? "", sobrenome: parts[0] ?? "" };
  return { nome: parts[0], sobrenome: parts.slice(1).join(" ") };
}

function onlyDigits(v: string | null | undefined): string {
  return (v ?? "").replace(/\D/g, "");
}

/** Log administrativo sem segredos. */
// deno-lint-ignore no-explicit-any
async function logEvent(admin: any, params: {
  clinicId: string | null;
  eventType: string;
  status: string;
  httpStatus?: number | null;
  message?: string | null;
  metadata?: Record<string, unknown>;
}) {
  try {
    await admin.from("platform_integration_logs").insert({
      provider_key: "memed",
      clinic_id: params.clinicId,
      event_type: params.eventType,
      status: params.status,
      http_status: params.httpStatus ?? null,
      message: params.message ?? null,
      metadata: params.metadata ?? {},
    });
  } catch (_err) {
    console.error("[memed] falha ao registrar log administrativo");
  }
}

async function memedFetch(
  config: MemedConfig,
  path: string,
  init: RequestInit,
): Promise<{ ok: boolean; status: number; body: unknown; code?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MEMED_TIMEOUT_MS);
  const sep = path.includes("?") ? "&" : "?";
  const url = `${joinMemedApiPath(config.baseUrl, path)}${sep}api-key=${encodeURIComponent(config.apiKey)}&secret-key=${encodeURIComponent(config.secretKey)}`;
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        "Content-Type": "application/vnd.api+json",
        Accept: "application/vnd.api+json",
        ...(init.headers ?? {}),
      },
    });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!res.ok) {
      console.error(`[memed] resposta ${res.status} em ${path}`);
      return {
        ok: false,
        status: res.status,
        body,
        code: res.status === 401 || res.status === 403 ? "MEMED_UNAUTHORIZED" : "MEMED_ERROR",
      };
    }
    return { ok: true, status: res.status, body };
  } catch (err) {
    const aborted = err instanceof DOMException && err.name === "AbortError";
    console.error(`[memed] ${aborted ? "timeout" : "falha de rede"} em ${path}`);
    return {
      ok: false,
      status: aborted ? 504 : 502,
      body: null,
      code: aborted ? "MEMED_TIMEOUT" : "MEMED_UNAVAILABLE",
    };
  } finally {
    clearTimeout(timer);
  }
}

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req, { methods: "POST, OPTIONS" });
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") {
    return json({ error: "Método não permitido.", code: "METHOD_NOT_ALLOWED" }, 405, cors);
  }

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );

  // ── 1. Autenticação obrigatória ───────────────────────────────
  const authHeader = req.headers.get("Authorization") ?? "";
  const jwt = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!jwt) {
    return json({ error: "Autenticação obrigatória.", code: "UNAUTHENTICATED" }, 401, cors);
  }
  const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
  const user = userData?.user ?? null;
  if (userErr || !user) {
    return json({ error: "Sessão inválida.", code: "UNAUTHENTICATED" }, 401, cors);
  }

  // ── 2. Rate limiting (fail-closed: integração externa + escrita) ─
  const ip = getClientIp(req);
  const limited = await enforceRateLimits(
    [
      { scope: "memed_prescriber_user", identifier: user.id, limit: 30, windowSeconds: 60 },
      { scope: "memed_prescriber_ip", identifier: ip, limit: 60, windowSeconds: 60 },
    ],
    cors,
    "closed",
  );
  if (limited) return limited;

  // ── 3. Entrada ────────────────────────────────────────────────
  let payload: { action?: string; professional_id?: string };
  try {
    payload = await req.json();
  } catch {
    return json({ error: "Requisição inválida.", code: "INVALID_BODY" }, 400, cors);
  }
  const action = payload.action as Action | undefined;
  const professionalId = (payload.professional_id ?? "").trim();
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!action || !["eligibility", "link", "sync", "token"].includes(action)) {
    return json({ error: "Ação inválida.", code: "INVALID_ACTION" }, 400, cors);
  }
  if (!uuidRe.test(professionalId)) {
    return json({ error: "Profissional inválido.", code: "INVALID_PROFESSIONAL" }, 400, cors);
  }

  // ── 4. Clínica e papel vêm SEMPRE do usuário autenticado ──────
  const { data: roleRow } = await admin
    .from("user_roles")
    .select("clinic_id, role")
    .eq("user_id", user.id)
    .limit(1)
    .maybeSingle();

  const clinicId = (roleRow?.clinic_id ?? null) as string | null;
  const role = (roleRow?.role ?? null) as string | null;
  if (!clinicId) {
    return json({ error: "Usuário sem clínica ativa.", code: "NO_CLINIC" }, 403, cors);
  }
  // Recepção não integra prescritor; owner/admin/profissional sim.
  if (!role || !["owner", "admin", "professional"].includes(role)) {
    return json({ error: "Sem permissão para esta operação.", code: "FORBIDDEN" }, 403, cors);
  }

  // ── 5. Memed habilitada para a clínica? ───────────────────────
  const { data: enabled, error: enabledErr } = await admin.rpc("clinic_integration_enabled", {
    _clinic_id: clinicId,
    _feature_key: "memed",
  });
  if (enabledErr || enabled !== true) {
    return json(
      { error: "Prescrição digital Memed não está habilitada para esta clínica.", code: "MEMED_DISABLED" },
      403,
      cors,
    );
  }

  // ── 6. Profissional precisa ser da MESMA clínica ──────────────
  const { data: professional } = await admin
    .from("professionals")
    .select("id, clinic_id, user_id, full_name, email, phone, council, council_state, registration_number, rqe, specialty_id")
    .eq("id", professionalId)
    .maybeSingle();

  if (!professional || professional.clinic_id !== clinicId) {
    return json({ error: "Profissional não encontrado.", code: "PROFESSIONAL_NOT_FOUND" }, 404, cors);
  }
  // Profissional só opera o próprio vínculo; owner/admin operam qualquer um da clínica.
  if (role === "professional" && professional.user_id !== user.id) {
    return json({ error: "Sem permissão para esta operação.", code: "FORBIDDEN" }, 403, cors);
  }

  const { data: existingLink } = await admin
    .from("professional_external_identities")
    .select("id, external_prescriber_id, status, last_synced_at, last_error_code")
    .eq("clinic_id", clinicId)
    .eq("professional_id", professionalId)
    .eq("provider", "memed")
    .maybeSingle();

  // ── B) consulta de vínculo ────────────────────────────────────
  if (action === "link") {
    return json({
      linked: !!existingLink?.external_prescriber_id,
      status: existingLink?.status ?? null,
      last_synced_at: existingLink?.last_synced_at ?? null,
      last_error_code: existingLink?.last_error_code ?? null,
    }, 200, cors);
  }

  // ── A) elegibilidade local (nunca expõe CPF/nascimento) ───────
  const { data: privateData } = await admin
    .from("professional_private_data")
    .select("cpf, birth_date")
    .eq("professional_id", professionalId)
    .eq("clinic_id", clinicId)
    .maybeSingle();

  const missing: string[] = [];
  if (!professional.full_name?.trim()) missing.push("full_name");
  if (!professional.council?.trim()) missing.push("council");
  if (!professional.registration_number?.trim()) missing.push("registration_number");
  if (!professional.council_state?.trim()) missing.push("council_state");
  if (onlyDigits(privateData?.cpf).length !== 11) missing.push("cpf");
  if (!privateData?.birth_date) missing.push("birth_date");

  if (action === "eligibility") {
    return json({
      eligible: missing.length === 0,
      missing_fields: missing,
      linked: !!existingLink?.external_prescriber_id,
      status: existingLink?.status ?? null,
    }, 200, cors);
  }

  // Daqui para baixo há chamada externa: exige dados completos.
  if (missing.length > 0) {
    return json(
      {
        error: "Cadastro do profissional incompleto para a prescrição digital.",
        code: "PROFESSIONAL_INCOMPLETE",
        missing_fields: missing,
      },
      422,
      cors,
    );
  }

  // ── Credenciais Memed (erro controlado se ausentes) ───────────
  const { config, missing: missingEnv } = loadMemedConfig();
  if (!config) {
    console.error(`[memed] configuração ausente: ${missingEnv.join(", ")}`);
    await logEvent(admin, {
      clinicId,
      eventType: `prescriber_${action}`,
      status: "error",
      message: "Memed não configurada",
      metadata: { missing_config: missingEnv },
    });
    return json({ error: "Memed não configurada.", code: "MEMED_NOT_CONFIGURED" }, 503, cors);
  }

  // Escrita de vínculo exige clínica apta (assinatura em dia).
  if (action === "sync") {
    const blocked = await guardClinicWrite(admin, clinicId, cors);
    if (blocked) return blocked;
  }

  const { nome, sobrenome } = splitName(professional.full_name as string);
  const cpf = onlyDigits(privateData!.cpf);

  // ── C) cadastrar/localizar/sincronizar prescritor ─────────────
  if (action === "sync") {
    // Limite extra por profissional: sincronização não é operação de repetição.
    const syncLimited = await enforceRateLimits(
      [{ scope: "memed_prescriber_sync", identifier: `${clinicId}:${professionalId}`, limit: 5, windowSeconds: 3600 }],
      cors,
      "closed",
    );
    if (syncLimited) return syncLimited;

    await logEvent(admin, {
      clinicId,
      eventType: "prescriber_sync_attempt",
      status: "started",
      metadata: { professional_id: professionalId, environment: config.environment },
    });

    const body = {
      data: {
        type: "usuarios",
        attributes: {
          external_id: professionalId,
          nome,
          sobrenome,
          data_nascimento: formatMemedBirthDate(privateData!.birth_date),
          cpf,
          board: {
            board_code: professional.council,
            board_state: professional.council_state,
            board_number: professional.registration_number,
          },
          ...(professional.rqe ? { rqe: professional.rqe } : {}),
          ...(professional.email ? { email: professional.email } : {}),
          ...(professional.phone ? { telefone: onlyDigits(professional.phone) } : {}),
          city: null,
        },
      },
    };

    const res = await memedFetch(config, "/v1/sinapse-prescricao/usuarios", {
      method: "POST",
      body: JSON.stringify(body),
    });

    // deno-lint-ignore no-explicit-any
    const resBody = res.body as any;
    const externalId: string | null =
      resBody?.data?.id?.toString?.() ??
      resBody?.data?.attributes?.["external-id"]?.toString?.() ??
      null;

    if (!res.ok || !externalId) {
      const code = res.code ?? "MEMED_UNEXPECTED_RESPONSE";
      await admin.from("professional_external_identities").upsert(
        {
          clinic_id: clinicId,
          professional_id: professionalId,
          provider: "memed",
          status: "error",
          last_error_code: code,
          created_by: user.id,
        },
        { onConflict: "clinic_id,professional_id,provider" },
      );
      await logEvent(admin, {
        clinicId,
        eventType: "prescriber_sync_error",
        status: "error",
        httpStatus: res.status,
        message: code,
        metadata: { professional_id: professionalId },
      });
      const userMessage = code === "MEMED_TIMEOUT" || code === "MEMED_UNAVAILABLE"
        ? "A prescrição digital está indisponível no momento. Tente novamente em instantes."
        : "Não foi possível concluir a integração da prescrição digital.";
      return json({ error: userMessage, code }, code === "MEMED_UNAUTHORIZED" ? 502 : 503, cors);
    }

    // ── D) guarda somente o identificador externo ───────────────
    const { error: upsertErr } = await admin.from("professional_external_identities").upsert(
      {
        clinic_id: clinicId,
        professional_id: professionalId,
        provider: "memed",
        external_prescriber_id: externalId,
        status: "active",
        last_synced_at: new Date().toISOString(),
        last_error_code: null,
        created_by: user.id,
      },
      { onConflict: "clinic_id,professional_id,provider" },
    );
    if (upsertErr) {
      console.error("[memed] falha ao gravar vínculo do prescritor");
      return json({ error: "Não foi possível salvar o vínculo.", code: "LINK_SAVE_FAILED" }, 500, cors);
    }

    await logEvent(admin, {
      clinicId,
      eventType: "prescriber_sync_completed",
      status: "success",
      httpStatus: res.status,
      metadata: { professional_id: professionalId, environment: config.environment },
    });

    return json({ linked: true, status: "active" }, 200, cors);
  }

  // ── E) token do prescritor: efêmero, nunca persistido/logado ──
  if (!existingLink?.external_prescriber_id) {
    return json({ error: "Prescritor ainda não sincronizado.", code: "LINK_NOT_FOUND" }, 409, cors);
  }

  const tokenLimited = await enforceRateLimits(
    [{ scope: "memed_prescriber_token", identifier: `${clinicId}:${professionalId}`, limit: 20, windowSeconds: 60 }],
    cors,
    "closed",
  );
  if (tokenLimited) return tokenLimited;

  const tokenRes = await memedFetch(
    config,
    `/v1/sinapse-prescricao/usuarios/${encodeURIComponent(existingLink.external_prescriber_id)}`,
    { method: "GET" },
  );
  // deno-lint-ignore no-explicit-any
  const token: string | null = (tokenRes.body as any)?.data?.attributes?.token ?? null;

  if (!tokenRes.ok || !token) {
    const code = tokenRes.code ?? "MEMED_TOKEN_ERROR";
    await logEvent(admin, {
      clinicId,
      eventType: "prescriber_token_error",
      status: "error",
      httpStatus: tokenRes.status,
      message: code,
      metadata: { professional_id: professionalId },
    });
    return json(
      { error: "Não foi possível iniciar a prescrição digital agora.", code },
      503,
      cors,
    );
  }

  await logEvent(admin, {
    clinicId,
    eventType: "prescriber_token_issued",
    status: "success",
    metadata: { professional_id: professionalId },
  });

  // Token devolvido apenas nesta resposta autenticada, sem cache/persistência.
  return new Response(JSON.stringify({ token, environment: config.environment }), {
    status: 200,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
});
