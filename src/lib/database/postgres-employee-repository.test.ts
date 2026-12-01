import { describe, expect, it, vi } from "vitest";

import type { PostgresClient } from "@/lib/database/postgres";
import {
  createRosterEmployeePostgres,
  updateRosterEmployeePostgres,
} from "@/lib/database/postgres-employee-repository";

function createArchivedEmployeeDatabase(): {
  actions: string[];
  client: PostgresClient;
} {
  const actions: string[] = [];
  const employee: {
    archived_at: string | null;
    birth_date: string | null;
    created_at: string;
    department_code: string;
    department_codes: string[];
    department_name: string;
    department_names: string[];
    display_name: string;
    doctor_code: null;
    email: string;
    id: string;
    is_active: boolean;
    specialty: null;
    updated_at: string;
    version: number;
  } = {
    archived_at: "2026-08-01T10:00:00.000Z",
    birth_date: "1990-08-02",
    created_at: "2026-07-25T10:00:00.000Z",
    department_code: "nursing",
    department_codes: ["nursing"],
    department_name: "Nursing",
    department_names: ["Nursing"],
    display_name: "Sample Nurse Alpha",
    doctor_code: null,
    email: "nurse.alpha@example.test",
    id: "employee-1",
    is_active: false,
    specialty: null,
    updated_at: "2026-08-01T10:00:00.000Z",
    version: 2,
  };

  const transaction = async (
    stringsOrValues: TemplateStringsArray | readonly unknown[],
    ...values: unknown[]
  ): Promise<unknown> => {
    if (!("raw" in stringsOrValues)) return stringsOrValues;
    const sql = Array.from(stringsOrValues as TemplateStringsArray).join("?");

    if (sql.includes("from public.departments") && sql.includes("limit 1")) {
      return [{ is_active: true }];
    }
    if (
      sql.includes("select id, display_name, email, department_code") &&
      sql.includes("for update")
    ) {
      return [
        {
          department_code: employee.department_code,
          display_name: employee.display_name,
          email: employee.email,
          id: employee.id,
          is_active: employee.is_active,
        },
      ];
    }
    if (sql.includes("from public.employees e") && sql.includes("where e.id")) {
      return [{ ...employee }];
    }
    if (sql.includes("from public.employee_aliases")) {
      return [
        {
          alias: employee.display_name,
          employee_id: employee.id,
        },
      ];
    }
    if (
      sql.includes("update public.employees") &&
      sql.includes("is_active = true")
    ) {
      employee.display_name = String(values[0]);
      employee.email = String(values[1]);
      employee.birth_date = values[2] === null ? null : String(values[2]);
      employee.is_active = true;
      employee.archived_at = null;
      employee.version += 1;
      return [{ id: employee.id }];
    }
    if (sql.includes("insert into public.employee_roster_actions")) {
      actions.push(String(values[2]));
      return [];
    }
    if (sql.includes("from public.leave_requests")) return [];
    return [];
  };
  const client = Object.assign(transaction, {
    begin: vi.fn(async (callback: (sql: PostgresClient) => Promise<unknown>) =>
      callback(client),
    ),
  }) as unknown as PostgresClient;
  return { actions, client };
}

describe("Postgres employee repository", () => {
  it("restores an archived employee with the same id", async () => {
    const { actions, client } = createArchivedEmployeeDatabase();

    const restored = await createRosterEmployeePostgres(
      client,
      {
        aliases: ["Nurse Alpha"],
        birthDate: "1991-02-03",
        departmentCode: "nursing",
        displayName: "Sample Nurse Alpha Updated",
        email: "NURSE.ALPHA@EXAMPLE.TEST",
      },
      "director-1",
    );

    expect(restored).toMatchObject({
      archivedAt: null,
      birthDate: "1991-02-03",
      displayName: "Sample Nurse Alpha Updated",
      id: "employee-1",
      isActive: true,
      version: 3,
    });
    expect(actions).toEqual(["restore"]);
  });

  it("translates a concurrent duplicate-email constraint race", async () => {
    const database = {
      begin: vi.fn().mockRejectedValue({
        code: "23505",
        constraint_name: "employees_email_unique",
      }),
    } as unknown as PostgresClient;

    await expect(
      updateRosterEmployeePostgres(
        database,
        "employee-1",
        { email: "duplicate@example.test", version: 1 },
        "director-1",
      ),
    ).rejects.toMatchObject({
      code: "employee_email_exists",
      message: "An employee with this email address already exists",
    });
  });
});
