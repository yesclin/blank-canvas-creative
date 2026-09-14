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
}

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
      { auth: { persistSession: false } },
    );
  }
  return cachedClient;
}

/**
 * Applies every rule. Returns the first verdict that blocks the request.
 * Fails open (allowed) if the counter store itself is unreachable, so an
 * infrastructure hiccup never locks legitimate users out.
 */
export async function checkRateLimits(rules: RateLimitRule[]): Promise<RateLimitVerdict> {
  const supabase = adminClient();
  let blocked: RateLimitVerdict | null = null;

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
        continue;
      }
      const result = data as { allowed?: boolean; retry_after?: number } | null;
      if (result && result.allowed === false && !blocked) {
        blocked = { allowed: false, retryAfter: Number(result.retry_after ?? 60) };
      }
    } catch (err) {
      console.error("[rate-limit] unexpected error", rule.scope, err);
    }
  }

  return blocked ?? { allowed: true, retryAfter: 0 };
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
