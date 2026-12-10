import { assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { formatMemedBirthDate } from "./memed-format.ts";

Deno.test("formats the civil birth date as dd/mm/YYYY without timezone shifts", () => {
  assertEquals(formatMemedBirthDate("1985-03-15"), "15/03/1985");
  assertEquals(formatMemedBirthDate("2026-02-13T00:00:00Z"), "13/02/2026");
});

Deno.test("rejects a malformed birth date", () => {
  assertThrows(() => formatMemedBirthDate("15/03/1985"));
});
