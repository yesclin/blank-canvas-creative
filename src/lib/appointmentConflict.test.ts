import { describe, expect, it } from "vitest";
import { isAppointmentConflict } from "./appointmentConflict";

describe("appointment conflict detection", () => {
  it("recognizes the database overlap error", () => {
    expect(isAppointmentConflict({ code: "23P01" })).toBe(true);
    expect(isAppointmentConflict({ message: "APPOINTMENT_SLOT_OCCUPIED" })).toBe(true);
  });
  it("does not disguise authorization or plan failures as a conflict", () => {
    expect(isAppointmentConflict({ code: "42501", message: "APPOINTMENT_NOT_AUTHORIZED" })).toBe(false);
    expect(isAppointmentConflict({ message: "PLAN_LIMIT_REACHED" })).toBe(false);
    expect(isAppointmentConflict(null)).toBe(false);
  });
});