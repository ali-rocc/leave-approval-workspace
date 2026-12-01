import { z } from "zod";

export const MAX_LEAVE_CATEGORIES = 50;
export const isProtectedLeaveCategory = (code: string) =>
  code === "annual_leave" || code === "excuse";

export const createLeaveCategorySchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(
      /^[A-Za-z][A-Za-z0-9 &'()./-]*$/u,
      "Use an English category name, such as Training Leave.",
    )
    .transform((name) => name.replace(/\s+/gu, " ")),
  color: z.string().regex(/^#[a-fA-F0-9]{6}$/u),
  maxAwayPerDay: z.number().int().min(1).max(99),
  maxDaysPerRequest: z.number().int().min(1).max(366),
});

export type CreateLeaveCategory = z.infer<typeof createLeaveCategorySchema>;
export interface LeaveCategory extends CreateLeaveCategory {
  code: string;
  isActive: boolean;
}

export function leaveCategoryCode(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .slice(0, 64)
    .replace(/_+$/gu, "");
}

export class LeaveCategoryError extends Error {
  constructor(
    public readonly code:
      "CATEGORY_EXISTS" | "CATEGORY_LIMIT" | "PROTECTED_CATEGORY",
    message: string,
  ) {
    super(message);
    this.name = "LeaveCategoryError";
  }
}

export function assertCategoryActivation(
  categories: Pick<LeaveCategory, "code" | "isActive">[],
) {
  if (
    categories.some(
      (category) =>
        isProtectedLeaveCategory(category.code) && !category.isActive,
    )
  )
    throw new LeaveCategoryError(
      "PROTECTED_CATEGORY",
      "Annual Leave and Excuse must stay active because they have dedicated processing rules.",
    );
}
