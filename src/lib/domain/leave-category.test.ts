import { describe, expect, it } from "vitest";
import { calendarSettingsUpdateSchema } from "./calendar";
import { createLeaveCategorySchema, leaveCategoryCode } from "./leave-category";

const input = {
  name: "Training Leave",
  color: "#0d9488",
  maxAwayPerDay: 2,
  maxDaysPerRequest: 30,
};

describe("leave category validation", () => {
  it("normalizes whitespace and gives equivalent names the same stable code", () => {
    expect(
      createLeaveCategorySchema.parse({ ...input, name: " Training   Leave " })
        .name,
    ).toBe("Training Leave");
    expect(leaveCategoryCode("Training Leave")).toBe("training_leave");
    expect(leaveCategoryCode("Training-Leave")).toBe("training_leave");
  });
  it("rejects supplied codes, invalid limits and names that the English form mapping cannot resolve", () => {
    for (const fields of [
      { code: "annual_leave" },
      { name: "" },
      { name: "تدريب عملي" },
      { color: "red" },
      { maxAwayPerDay: 0 },
      { maxDaysPerRequest: 367 },
    ])
      expect(
        createLeaveCategorySchema.safeParse({ ...input, ...fields }).success,
      ).toBe(false);
  });
  it("rejects duplicate names, duplicate codes and disabling system categories in settings", () => {
    const schema = calendarSettingsUpdateSchema.shape.categories;
    const category = { ...input, code: "training_leave", isActive: true };
    expect(
      schema.safeParse([category, { ...category, name: "Different name" }])
        .success,
    ).toBe(false);
    expect(
      schema.safeParse([
        category,
        { ...category, code: "another", name: "TRAINING LEAVE" },
      ]).success,
    ).toBe(false);
    for (const code of ["annual_leave", "excuse"])
      expect(
        schema.safeParse([{ ...category, code, isActive: false }]).success,
      ).toBe(false);
    expect(schema.safeParse([{ ...category, isActive: false }]).success).toBe(
      true,
    );
  });
});
