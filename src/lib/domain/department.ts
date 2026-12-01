import { z } from "zod";

export const MAX_DEPARTMENTS = 100;

export function departmentCode(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .slice(0, 64)
    .replace(/_+$/gu, "");
}

// These codes are already interpreted as aliases of existing departments by intake.
const reservedAliases = new Set([
  "doctor",
  "lab",
  "nurse",
  "receptionist",
  "accountant",
  "administrator",
]);

export const createDepartmentSchema = z
  .strictObject({
    name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(
        /^[A-Za-z][A-Za-z0-9 &'()./-]*$/u,
        "Use an English department name, such as Quality Assurance.",
      )
      .transform((name) => name.replace(/\s+/gu, " "))
      .refine(
        (name) => !reservedAliases.has(departmentCode(name)),
        "This name is already used by form routing. Choose a distinct department name.",
      ),
    color: z.string().regex(/^#[a-fA-F0-9]{6}$/u),
    maxAwayPerDay: z.number().int().min(1).max(99),
    warningAt: z.number().int().min(1).max(99),
  })
  .refine((input) => input.warningAt <= input.maxAwayPerDay, {
    path: ["warningAt"],
    message: "Warning level cannot exceed the daily limit",
  });

export type CreateDepartment = z.infer<typeof createDepartmentSchema>;
export interface Department {
  code: string;
  name: string;
  isActive: boolean;
}
export interface CreatedDepartment extends Department, CreateDepartment {
  staffCount: number;
}

export class DepartmentError extends Error {
  constructor(
    public readonly code: "DEPARTMENT_EXISTS" | "DEPARTMENT_LIMIT",
    message: string,
  ) {
    super(message);
    this.name = "DepartmentError";
  }
}
