import { describe, expect, it } from "vitest";
import { createDepartmentSchema, departmentCode } from "./department";

const valid = {
  name: "Quality Assurance",
  color: "#475569",
  maxAwayPerDay: 2,
  warningAt: 1,
};

describe("department creation", () => {
  it("normalizes names and keeps generated codes within database constraints", () => {
    const parsed = createDepartmentSchema.parse({
      ...valid,
      name: "  Quality   Assurance  ",
    });
    expect(parsed.name).toBe(valid.name);
    expect(departmentCode(parsed.name)).toBe("quality_assurance");
    expect(departmentCode("A".repeat(63) + " and more")).toBe("a".repeat(63));
    expect(departmentCode("Quality-Assurance")).toBe(
      departmentCode(valid.name),
    );
  });
  it("rejects invalid limits, reserved intake aliases and caller-supplied system codes", () => {
    for (const input of [
      { ...valid, warningAt: 3 },
      { ...valid, maxAwayPerDay: 0 },
      { ...valid, warningAt: 1.5 },
      { ...valid, color: "red" },
      { ...valid, name: "123 Department" },
      { ...valid, name: "Doctor" },
      { ...valid, name: "Administrator" },
      { ...valid, code: "doctors" },
      { ...valid, isActive: false },
    ])
      expect(createDepartmentSchema.safeParse(input).success).toBe(false);
  });
});
