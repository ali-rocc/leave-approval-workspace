import { z } from "zod";

import { accountEmailSchema } from "@/lib/auth/account-email";

/**
 * `manager` is the persisted role used for a department's direct supervisor.
 * Keep the value stable for existing accounts and assignments; the interface
 * presents it as "Direct Supervisor". HR is intentionally a separate,
 * organization-wide review role.
 */
export const USER_ROLES = [
  "viewer",
  "manager",
  "hr_manager",
  "director",
] as const;
export const userRoleSchema = z.enum(USER_ROLES);
export type UserRole = (typeof USER_ROLES)[number];

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 1_024;

export const emailSchema = z.email().trim().toLowerCase().max(254);
export const passwordSchema = z
  .string()
  .min(
    PASSWORD_MIN_LENGTH,
    `Password must be at least ${PASSWORD_MIN_LENGTH} characters`,
  )
  .max(PASSWORD_MAX_LENGTH, "Password is too long");

export const loginRequestSchema = z.strictObject({
  // Canonicalize IDN domains at login, but deliberately do not run the
  // disposable-domain policy here so legacy accounts are never locked out.
  email: accountEmailSchema,
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});

export const changePasswordRequestSchema = z
  .strictObject({
    currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
    newPassword: passwordSchema,
  })
  .refine((value) => value.currentPassword !== value.newPassword, {
    message: "New password must differ from the current password",
    path: ["newPassword"],
  });

export const createUserInputSchema = z.strictObject({
  displayName: z.string().trim().min(1).max(200),
  email: accountEmailSchema,
  password: passwordSchema,
  role: userRoleSchema,
});

export const updateUserInputSchema = z
  .strictObject({
    displayName: z.string().trim().min(1).max(200).optional(),
    isActive: z.boolean().optional(),
    role: userRoleSchema.optional(),
    unassignDepartments: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.displayName !== undefined ||
      value.isActive !== undefined ||
      value.role !== undefined,
    {
      message: "At least one user field must be supplied",
    },
  )
  .refine(
    (value) =>
      value.unassignDepartments !== true ||
      value.isActive === false ||
      value.role !== undefined,
    {
      message:
        "Department assignments can only be removed while deactivating or changing a Direct Supervisor role",
      path: ["unassignDepartments"],
    },
  );

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
  mustChangePassword: boolean;
}

export interface AuthSession {
  user: AuthUser;
  expiresAt: string;
}

export type CreateUserInput = z.infer<typeof createUserInputSchema>;
export type UpdateUserInput = z.infer<typeof updateUserInputSchema>;

export const requestEmailChangeSchema = z.strictObject({
  currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  newEmail: accountEmailSchema,
});

export const confirmEmailChangeSchema = z.strictObject({
  token: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/, "Confirmation token is invalid"),
});

export type RequestEmailChangeInput = z.infer<typeof requestEmailChangeSchema>;
