import { describe, expect, it } from "vitest";

import {
  createEmployeeInputSchema,
  updateEmployeeInputSchema,
} from "@/lib/domain/employee";

const baseEmployee = {
  aliases: [],
  departmentCode: "nursing",
  displayName: "Sample Employee",
  email: "employee@example.test",
};

describe("employee birthdate validation", () => {
  it("accepts a department-only edit and rejects account-role edits", () => {
    expect(
      updateEmployeeInputSchema.parse({ departmentCode: "hr", version: 2 }),
    ).toEqual({ departmentCode: "hr", version: 2 });
    expect(
      updateEmployeeInputSchema.safeParse({ role: "hr_manager", version: 2 })
        .success,
    ).toBe(false);
    expect(
      updateEmployeeInputSchema.safeParse({ departmentCode: "", version: 2 })
        .success,
    ).toBe(false);
  });
  it("accepts an optional valid birthdate on create and update", () => {
    expect(
      createEmployeeInputSchema.parse({
        ...baseEmployee,
        birthDate: "1990-08-02",
      }).birthDate,
    ).toBe("1990-08-02");
    expect(
      updateEmployeeInputSchema.parse({ birthDate: null, version: 1 }),
    ).toEqual({ birthDate: null, version: 1 });
  });

  it.each(["not-a-date", "2025-02-29", "1899-12-31", "2999-01-01"])(
    "rejects invalid birthdate %s",
    (birthDate) => {
      expect(
        createEmployeeInputSchema.safeParse({
          ...baseEmployee,
          birthDate,
        }).success,
      ).toBe(false);
    },
  );
});
