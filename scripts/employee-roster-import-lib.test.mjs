import { describe, expect, it } from "vitest";

import { parseEmployeeWorkbook } from "./employee-roster-import-lib.mjs";

function workbook(rows) {
  return {
    name: "Employees",
    rows: [["الاسم اللاتيني", "البريد الإلكتروني 1", "الاسم", ""], ...rows],
  };
}

describe("employee roster workbook import", () => {
  it("normalizes employees, departments, doctors, and aliases", () => {
    const result = parseEmployeeWorkbook(
      workbook([
        [
          " SAMPLE DOCTOR ",
          " Doctor@Example.com ",
          "طبيب تجريبي",
          "General Dentist",
        ],
        [
          "Sample Assistant",
          "assistant@example.com",
          "مساعد تجريبي",
          "assistant",
        ],
        ["Sample Manager", "manager@example.com", "", "manager"],
        ["Sample Director", "director@example.com", "", "director"],
        ["Sample IT", "it@example.com", "", "it"],
        ["Sample Accountant", "accountant@example.com", "", "accountant"],
        ["Sample Inventory", "inventory@example.com", "", "inventory"],
        ["Blank Specialty", "blank@example.com", "طبيب آخر", ""],
      ]),
      {
        blankJobDepartment: "doctors",
        secondaryDepartments: new Map([
          ["accountant@example.com", ["inventory"]],
        ]),
      },
    );

    expect(result.counts).toMatchObject({
      accounting: 1,
      doctors: 2,
      inventory: 2,
      nursing: 1,
    });
    expect(result.employees).toHaveLength(5);
    expect(result.membershipCount).toBe(6);
    expect(result.excludedRows).toHaveLength(3);
    expect(result.employees[0]).toMatchObject({
      departmentCode: "doctors",
      departmentCodes: ["doctors"],
      displayName: "Dr. Sample Doctor",
      email: "doctor@example.com",
      specialty: "General Dentistry",
    });
    expect(result.employees[0].aliases.map((alias) => alias.alias)).toContain(
      "طبيب تجريبي",
    );
    expect(
      result.employees.find(
        (employee) => employee.email === "accountant@example.com",
      ),
    ).toMatchObject({
      departmentCode: "accounting",
      departmentCodes: ["accounting", "inventory"],
    });
    expect(
      result.employees.find(
        (employee) => employee.email === "blank@example.com",
      )?.specialty,
    ).toContain("source workbook was blank");
  });

  it("requires an explicit decision for blank job titles", () => {
    expect(() =>
      parseEmployeeWorkbook(
        workbook([["Blank Job", "blank@example.com", "", ""]]),
      ),
    ).toThrow("--blank-job-department doctors");
  });

  it("rejects duplicate emails after normalization", () => {
    expect(() =>
      parseEmployeeWorkbook(
        workbook([
          ["One", "SAME@example.com", "", "assistant"],
          ["Two", "same@example.com", "", "assistant"],
        ]),
      ),
    ).toThrow("Duplicate employee email");
  });

  it("rejects unrecognized job classifications", () => {
    expect(() =>
      parseEmployeeWorkbook(
        workbook([["One", "one@example.com", "", "Unknown Role"]]),
      ),
    ).toThrow("unsupported job title");
  });

  it("rejects a secondary department for an employee outside the roster", () => {
    expect(() =>
      parseEmployeeWorkbook(
        workbook([["One", "one@example.com", "", "assistant"]]),
        {
          secondaryDepartments: new Map([
            ["missing@example.com", ["inventory"]],
          ]),
        },
      ),
    ).toThrow("Secondary-department employee is not in the imported roster");
  });

  it("rejects an unsupported secondary department", () => {
    expect(() =>
      parseEmployeeWorkbook(
        workbook([["One", "one@example.com", "", "assistant"]]),
        {
          secondaryDepartments: new Map([
            ["one@example.com", ["administration"]],
          ]),
        },
      ),
    ).toThrow("unsupported department");
  });
});
