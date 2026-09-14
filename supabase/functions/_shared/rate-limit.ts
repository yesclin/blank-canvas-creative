/**
 * Centralized rate limiting for Edge Functions.
 *
 * Storage is the database (`public.rate_limit_counters`) through the atomic
 * `rate_limit_hit` RPC — never in-memory, so limits hold across isolates and
 * regions and cannot be bypassed by hitting a fresh instance.
 *
 * Identifiers are hashed inside the database (sha256), so no raw token, e-mail
 * or password ever lands in storage.
 *
 * IP trust model: this project runs behind Supabase's edge (Cloudflare), which
 * overwrites `cf-connecting-ip` with the real peer address — that is the
 * authoritative source. `x-forwarded-for`/`x-real-ip` are fallbacks only and
 * their first hop can be forged, so they are never preferred.
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

export interface RateLimitRule {
  /** Bucket namespace, e.g. "pwreset_email". */
  scope: string;
  /** Identifier that composes the key (hashed server-side). */
  identifier: string;
  /** Max hits allowed inside the window. */
  limit: number;
  /** Window length in seconds. */
  windowSeconds: number;
}

export interface RateLimitVerdict {
  allowed: boolean;
  retryAfter: number;
  /** True when the counter store itself failed (not a real limit hit). */
  storeFailed: boolean;
}

/**
 * How an endpoint reacts when the counter store itself fails.
 * - "closed": deny with 503 and never run the operation (writes, auth, invites).
 * - "open": proceed without limiting (low-risk read-only lookups only).
 */
export type RateLimitFailureMode = "closed" | "open";

export function getClientIp(req: Request): string {
  const h = req.headers;
  const candidate =
    h.get("cf-connecting-ip") ||
    h.get("x-real-ip") ||
    (h.get("x-forwarded-for") || "").split(",")[0];
  const ip = (candidate || "").trim();
  return ip || "unknown";
}

/** Normalize an e-mail before it becomes part of a rate limit key. */
export function normalizeIdentifier(value: string | null | undefined): string {
  return (value || "").trim().toLowerCase();
}

let cachedClient: ReturnType<typeof createClient> | null = null;
function adminClient() {
  if (!cachedClient) {
    cachedClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      {
        auth: { persistSession: false, autoRefreshToken: false },
        // Late-bound fetch: keeps the client honest about the current global
        // fetch instead of capturing it at construction time.
        global: { fetch: (...args) => globalThis.fetch(...args) },
      },
    );
  }
  return cachedClient;
}

/**
 * Applies every rule. Returns the first verdict that blocks the request and
 * reports whether the counter store itself failed (`storeFailed`).
 *
 * A store failure is NEVER reported as an allowed request: callers decide,
 * per endpoint, whether that means 503 (fail-closed) or proceeding without a
 * limit (fail-open). Use `enforceRateLimits` instead of reading this directly.
 *
 * Logs carry only the bucket scope and the error message — never identifiers,
 * e-mails, tokens or passwords.
 */
export async function checkRateLimits(rules: RateLimitRule[]): Promise<RateLimitVerdict> {
  const supabase = adminClient();
  let blocked: RateLimitVerdict | null = null;
  let storeFailed = false;

  for (const rule of rules) {
    try {
      const { data, error } = await supabase.rpc("rate_limit_hit", {
        _scope: rule.scope,
        _identifier: rule.identifier || "unknown",
        _limit: rule.limit,
        _window_seconds: rule.windowSeconds,
      });
      if (error) {
        console.error("[rate-limit] store error", rule.scope, error.message);
        storeFailed = true;
        continue;
      }
      const result = data as { allowed?: boolean; retry_after?: number } | null;
      if (!result || typeof result.allowed !== "boolean") {
        console.error("[rate-limit] unexpected store payload", rule.scope);
        storeFailed = true;
        continue;
      }
      if (result.allowed === false && !blocked) {
        blocked = {
          allowed: false,
          retryAfter: Number(result.retry_after ?? 60),
          storeFailed: false,
        };
      }
    } catch (err) {
      console.error(
        "[rate-limit] unexpected error",
        rule.scope,
        err instanceof Error ? err.message : "unknown",
      );
      storeFailed = true;
    }
  }

  if (blocked) return blocked;
  return { allowed: !storeFailed, retryAfter: 0, storeFailed };
}

/**
 * Single entry point for Edge Functions.
 *
 * Returns a Response when the request must NOT proceed:
 * - 429 (with Retry-After) when the limit was really exceeded;
 * - 503 (with Retry-After) when the limiter failed and mode is "closed".
 * Returns null when the handler may continue.
 */
export async function enforceRateLimits(
  rules: RateLimitRule[],
  corsHeaders: Record<string, string>,
  mode: RateLimitFailureMode,
): Promise<Response | null> {
  const verdict = await checkRateLimits(rules);

  if (verdict.storeFailed) {
    if (mode === "closed") {
      console.error("[rate-limit] fail-closed: refusing request, limiter unavailable");
      return rateLimiterUnavailableResponse(corsHeaders);
    }
    console.error("[rate-limit] fail-open: proceeding without limit, limiter unavailable");
    return null;
  }

  if (!verdict.allowed) {
    return tooManyRequestsResponse(verdict.retryAfter, corsHeaders);
  }

  return null;
}

/**
 * Generic 503 for fail-closed endpoints. Exposes no internal detail about why
 * the limiter failed.
 */
export function rateLimiterUnavailableResponse(
  corsHeaders: Record<string, string>,
  retryAfter = 30,
): Response {
  return new Response(
    JSON.stringify({
      error: "Serviço temporariamente indisponível. Tente novamente em instantes.",
      code: "service_unavailable",
    }),
    {
      status: 503,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
        "Retry-After": String(Math.max(1, Math.ceil(retryAfter))),
      },
    },
  );
}

/**
 * Generic 429 response. The message never reveals whether an e-mail, user,
 * invite or record exists.
 */
export function tooManyRequestsResponse(
  retryAfter: number,
  corsHeaders: Record<string, string>,
): Response {
  return new Response(
    JSON.stringify({
      error: "Muitas tentativas. Tente novamente mais tarde.",
      code: "rate_limited",
      retry_after: retryAfter,
    }),
    {
      status: 429,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
        "Retry-After": String(Math.max(1, Math.ceil(retryAfter))),
      },
    },
  );
}
