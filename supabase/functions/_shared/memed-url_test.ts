import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { joinMemedApiPath } from "./memed-url.ts";

Deno.test("does not duplicate /v1 when the configured base already contains it", () => {
  assertEquals(
    joinMemedApiPath(
      "https://integrations.api.memed.com.br/v1",
      "/v1/sinapse-prescricao/usuarios",
    ),
    "https://integrations.api.memed.com.br/v1/sinapse-prescricao/usuarios",
  );
});

Deno.test("keeps compatibility with a base URL without /v1", () => {
  assertEquals(
    joinMemedApiPath(
      "https://integrations.api.memed.com.br/",
      "/v1/sinapse-prescricao/usuarios/123",
    ),
    "https://integrations.api.memed.com.br/v1/sinapse-prescricao/usuarios/123",
  );
});
