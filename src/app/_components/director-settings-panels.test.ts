import { describe, expect, it } from "vitest";

import {
  buildUserUpdateRequestBody,
  departmentManagerOptionLabel,
  departmentManagerRoutingExplanation,
  employeeCreateSuccessMessage,
  upsertRosterEmployee,
  validateEmployeeBirthDate,
  validateEmployeeEmail,
} from "@/app/_components/director-settings-panels";

describe("user account update confirmation", () => {
  it("only includes the destructive routing flag after explicit confirmation", () => {
    expect(buildUserUpdateRequestBody({ isActive: false }, false)).toEqual({
      isActive: false,
    });
    expect(buildUserUpdateRequestBody({ isActive: false }, true)).toEqual({
      isActive: false,
      unassignDepartments: true,
    });
  });
});

describe("employee directory email validation", () => {
  it("requires a personal email when adding or editing an employee", () => {
    expect(validateEmployeeEmail("")).toBe(
      "Enter the employee's personal email address.",
    );
    expect(validateEmployeeEmail("   ")).toBe(
      "Enter the employee's personal email address.",
    );
  });

  it("provides an English error for malformed email addresses", () => {
    expect(validateEmployeeEmail("not-an-email")).toBe(
      "Enter a valid email address, such as name@example.com.",
    );
  });

  it("accepts and trims a valid personal email", () => {
    expect(validateEmployeeEmail(" employee@example.test ")).toBeNull();
  });
});

describe("employee birthdate validation", () => {
  it("allows an empty or valid historical birthdate", () => {
    expect(validateEmployeeBirthDate("")).toBeNull();
    expect(validateEmployeeBirthDate("1990-08-02")).toBeNull();
  });

  it("rejects impossible, very old, and future birthdates", () => {
    expect(validateEmployeeBirthDate("2025-02-29")).toBe(
      "Enter a valid birthdate.",
    );
    expect(validateEmployeeBirthDate("1899-12-31")).toContain("1900");
    expect(validateEmployeeBirthDate("2999-01-01")).toBe(
      "Birthdate cannot be in the future.",
    );
  });
});

describe("department manager routing copy", () => {
  it("explains form-first fallback routing in the fixed workflow", () => {
    expect(
      departmentManagerRoutingExplanation("supervisor_then_director"),
    ).toContain("selected in the form reviews first");
    expect(
      departmentManagerRoutingExplanation("supervisor_then_director"),
    ).toContain("department supervisor assignment is used as the fallback");
  });

  it("does not change the fixed sequence for legacy mode values", () => {
    expect(departmentManagerRoutingExplanation("manager_one_step")).toBe(
      departmentManagerRoutingExplanation("supervisor_then_director"),
    );
  });

  it("labels manager choices with both identity fields", () => {
    expect(
      departmentManagerOptionLabel({
        displayName: "Sample Manager Alpha",
        email: "manager.alpha@example.test",
        id: "manager-alpha",
      }),
    ).toBe("Sample Manager Alpha - manager.alpha@example.test");
  });
});

describe("employee roster state updates", () => {
  const archivedEmployee = {
    aliases: ["Sample Assistant Echo"],
    archivedAt: "2026-08-05T12:00:00.000Z",
    birthDate: "1990-08-02",
    createdAt: "2026-07-25T10:00:00.000Z",
    departmentCode: "nursing",
    departmentCodes: ["nursing"],
    departmentName: "Nursing",
    departmentNames: ["Nursing"],
    displayName: "Sample Dental Assistant Echo",
    doctorCode: null,
    email: "assistant.echo@example.test",
    id: "employee-1",
    isActive: false,
    specialty: null,
    updatedAt: "2026-08-05T12:00:00.000Z",
    version: 2,
  };

  it("replaces an archived employee after re-add instead of appending a duplicate", () => {
    const restoredEmployee = {
      ...archivedEmployee,
      archivedAt: null,
      isActive: true,
      updatedAt: "2026-08-06T12:00:00.000Z",
      version: 3,
    };

    const result = upsertRosterEmployee([archivedEmployee], restoredEmployee);

    expect(result).toEqual([restoredEmployee]);
    expect(result).toHaveLength(1);
  });

  it("reports restoration instead of creation for an archived employee", () => {
    const restoredEmployee = {
      ...archivedEmployee,
      archivedAt: null,
      isActive: true,
      version: 3,
    };

    expect(employeeCreateSuccessMessage(restoredEmployee, true)).toBe(
      "Sample Dental Assistant Echo already existed in the archive and was restored to the active roster.",
    );
  });

  it("appends a genuinely new employee", () => {
    const newEmployee = {
      ...archivedEmployee,
      archivedAt: null,
      email: "assistant.foxtrot@example.test",
      id: "employee-2",
      isActive: true,
      version: 1,
    };

    const result = upsertRosterEmployee([archivedEmployee], newEmployee);

    expect(result).toEqual([archivedEmployee, newEmployee]);
  });
});
