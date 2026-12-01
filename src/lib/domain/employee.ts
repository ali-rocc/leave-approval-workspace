import { z } from "zod";

const departmentCodeSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/)
  .max(64);
const employeeEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email()
  .max(254, "Email must be 254 characters or fewer");

function currentRiyadhDate(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "Asia/Riyadh",
    year: "numeric",
  }).formatToParts(new Date());
  const value = (type: "day" | "month" | "year") =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

const employeeBirthDateSchema = z.iso
  .date({ error: "Birthdate must be a valid date" })
  .refine((value) => value >= "1900-01-01", {
    message: "Birthdate must be on or after January 1, 1900",
  })
  .refine((value) => value <= currentRiyadhDate(), {
    message: "Birthdate cannot be in the future",
  });

export const createEmployeeInputSchema = z
  .strictObject({
    aliases: z.array(z.string().trim().min(1).max(120)).max(30).default([]),
    birthDate: employeeBirthDateSchema.nullable().optional(),
    departmentCode: departmentCodeSchema,
    displayName: z.string().trim().min(1).max(120),
    email: employeeEmailSchema,
    specialty: z
      .union([z.string().trim().min(1).max(160), z.null()])
      .optional(),
  })
  .superRefine((employee, context) => {
    if (
      employee.departmentCode === "doctors" &&
      (!employee.specialty || employee.specialty.trim() === "")
    ) {
      context.addIssue({
        code: "custom",
        path: ["specialty"],
        message: "A specialty is required for doctors",
      });
    }
    if (
      employee.departmentCode !== "doctors" &&
      employee.specialty !== undefined &&
      employee.specialty !== null
    ) {
      context.addIssue({
        code: "custom",
        path: ["specialty"],
        message: "Specialty is only available for doctors",
      });
    }
  });

export const updateEmployeeInputSchema = z
  .strictObject({
    birthDate: employeeBirthDateSchema.nullable().optional(),
    departmentCode: departmentCodeSchema.optional(),
    email: employeeEmailSchema.optional(),
    isActive: z.boolean().optional(),
    version: z.number().int().min(1),
  })
  .refine(
    (employee) =>
      employee.birthDate !== undefined ||
      employee.departmentCode !== undefined ||
      employee.email !== undefined ||
      employee.isActive !== undefined,
    {
      message: "At least one employee change is required",
    },
  );

export const archiveEmployeeInputSchema = z.strictObject({
  version: z.number().int().min(1),
});

export type CreateEmployeeInput = z.infer<typeof createEmployeeInputSchema>;
export type UpdateEmployeeInput = z.infer<typeof updateEmployeeInputSchema>;

export interface EmployeeDepartment {
  code: string;
  name: string;
}

export interface RosterEmployee {
  aliases: string[];
  archivedAt: string | null;
  birthDate: string | null;
  createdAt: string;
  departmentCode: string;
  departmentCodes: string[];
  departmentName: string;
  departmentNames: string[];
  displayName: string;
  doctorCode: string | null;
  email: string | null;
  id: string;
  isActive: boolean;
  specialty: string | null;
  updatedAt: string;
  version: number;
}

export function normalizeEmployeeAlias(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}
