/**
 * Tests for the shared rate limiter's failure semantics.
 *
 * The counter store is simulated by stubbing `fetch` (supabase-js uses it), so
 * these tests cover: real limit exceeded -> 429 + Retry-After, store failure ->
 * 503 on fail-closed endpoints and pass-through on fail-open endpoints.
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { enforceRateLimits, type RateLimitRule } from "./rate-limit.ts";

Deno.env.set("SUPABASE_URL", "https://stub.supabase.co");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "stub-service-role-key");

const CORS = { "Access-Control-Allow-Origin": "https://yesclin.com.br" };
const RULES: RateLimitRule[] = [
  { scope: "test_scope", identifier: "user@example.com", limit: 5, windowSeconds: 60 },
];

const realFetch = globalThis.fetch;

function stubFetch(handler: () => Response | Promise<Response>) {
  globalThis.fetch = (() => Promise.resolve(handler())) as typeof fetch;
}

function restoreFetch() {
  globalThis.fetch = realFetch;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

Deno.test("allows the request when under the limit", async () => {
  stubFetch(() => jsonResponse({ allowed: true, retry_after: 0 }));
  try {
    assertEquals(await enforceRateLimits(RULES, CORS, "closed"), null);
    assertEquals(await enforceRateLimits(RULES, CORS, "open"), null);
  } finally {
    restoreFetch();
  }
});

Deno.test("returns 429 with Retry-After when the limit is really exceeded", async () => {
  stubFetch(() => jsonResponse({ allowed: false, retry_after: 42 }));
  try {
    for (const mode of ["closed", "open"] as const) {
      const res = await enforceRateLimits(RULES, CORS, mode);
      assert(res, `expected a response for mode ${mode}`);
      assertEquals(res!.status, 429);
      assertEquals(res!.headers.get("Retry-After"), "42");
      const body = await res!.json();
      assertEquals(body.code, "rate_limited");
      // Never reveals whether the e-mail/user/invite exists.
      assert(!JSON.stringify(body).includes("user@example.com"));
    }
  } finally {
    restoreFetch();
  }
});

Deno.test("fail-closed: limiter error becomes 503 and the operation is skipped", async () => {
  stubFetch(() => jsonResponse({ message: "boom" }, 500));
  try {
    const res = await enforceRateLimits(RULES, CORS, "closed");
    assert(res, "expected the request to be refused");
    assertEquals(res!.status, 503);
    assert(res!.headers.get("Retry-After"));
    const body = await res!.json();
    assertEquals(body.code, "service_unavailable");
    // No internal detail leaks to the client.
    const raw = JSON.stringify(body);
    assert(!raw.includes("boom"));
    assert(!raw.includes("user@example.com"));
  } finally {
    restoreFetch();
  }
});

Deno.test("fail-closed: network exception also becomes 503", async () => {
  globalThis.fetch = (() => Promise.reject(new Error("network down"))) as typeof fetch;
  try {
    const res = await enforceRateLimits(RULES, CORS, "closed");
    assert(res);
    assertEquals(res!.status, 503);
  } finally {
    restoreFetch();
  }
});

Deno.test("fail-closed: malformed store payload is treated as a failure", async () => {
  stubFetch(() => jsonResponse({ unexpected: true }));
  try {
    const res = await enforceRateLimits(RULES, CORS, "closed");
    assert(res);
    assertEquals(res!.status, 503);
  } finally {
    restoreFetch();
  }
});

Deno.test("fail-open: limiter error lets low-risk read-only lookups proceed", async () => {
  stubFetch(() => jsonResponse({ message: "boom" }, 500));
  try {
    assertEquals(await enforceRateLimits(RULES, CORS, "open"), null);
  } finally {
    restoreFetch();
  }
});

Deno.test("CORS headers are preserved on both 429 and 503", async () => {
  stubFetch(() => jsonResponse({ allowed: false, retry_after: 10 }));
  try {
    const limited = await enforceRateLimits(RULES, CORS, "closed");
    assertEquals(
      limited!.headers.get("Access-Control-Allow-Origin"),
      "https://yesclin.com.br",
    );
  } finally {
    restoreFetch();
  }
  stubFetch(() => jsonResponse({}, 500));
  try {
    const unavailable = await enforceRateLimits(RULES, CORS, "closed");
    assertEquals(
      unavailable!.headers.get("Access-Control-Allow-Origin"),
      "https://yesclin.com.br",
    );
  } finally {
    restoreFetch();
  }
});
