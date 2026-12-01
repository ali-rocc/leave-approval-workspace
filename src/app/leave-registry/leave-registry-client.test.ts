import { describe, expect, it } from "vitest";

import {
  buildRegistryApiQuery,
  parseRegistrySearchParams,
} from "@/app/leave-registry/registry-filters";

describe("Leave Registry filters", () => {
  it("accepts custom category codes in registry filters", () => {
    const query = new URLSearchParams(
      buildRegistryApiQuery(
        parseRegistrySearchParams({ category: "training_leave" }),
      ),
    );
    expect(query.get("category")).toBe("training_leave");
  });

  it("translates a year and canonical filters into the authorized Requests query", () => {
    const query = new URLSearchParams(
      buildRegistryApiQuery(
        parseRegistrySearchParams({
          category: "sick_leave",
          department: "laboratory",
          employeeId: "employee-1",
          source: "google_forms",
          status: "approved",
          year: "2026",
        }),
      ),
    );

    expect(Object.fromEntries(query)).toMatchObject({
      category: "sick_leave",
      department: "laboratory",
      employeeId: "employee-1",
      from: "2026-01-01",
      kind: "leave",
      source: "google_forms",
      status: "approved",
      to: "2026-12-31",
      view: "all",
    });
  });

  it("keeps explicit date ranges and ignores malformed dates", () => {
    const filters = parseRegistrySearchParams({
      from: "2026-03-01",
      to: "not-a-date",
    });
    const query = new URLSearchParams(buildRegistryApiQuery(filters));

    expect(query.get("from")).toBe("2026-03-01");
    expect(query.has("to")).toBe(false);
  });
});
