import { z } from "zod";

const departmentCodeSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/)
  .max(64);

export const updateDepartmentManagerInputSchema = z.strictObject({
  managerUserId: z.string().trim().min(1).max(200).nullable(),
  version: z.int().min(1),
});

export type UpdateDepartmentManagerInput = z.infer<
  typeof updateDepartmentManagerInputSchema
>;

export const departmentManagerRouteParamsSchema = z.strictObject({
  departmentCode: departmentCodeSchema,
});

export interface DepartmentManagerOption {
  displayName: string;
  email: string;
  id: string;
}

export interface DepartmentManagerAssignment {
  departmentCode: string;
  departmentName: string;
  employeeCount: number;
  manager: DepartmentManagerOption | null;
  updatedAt: string;
  updatedBy: DepartmentManagerOption | null;
  version: number;
}

export interface DepartmentManagerSettings {
  assignments: DepartmentManagerAssignment[];
  managers: DepartmentManagerOption[];
}
