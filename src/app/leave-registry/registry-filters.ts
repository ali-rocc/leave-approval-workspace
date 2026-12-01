const PAGE_SIZE = 100;

export interface RegistryFilters {
  category: string;
  department: string;
  employee: string;
  employeeId: string;
  from: string;
  source: string;
  status: string;
  to: string;
  year: string;
}

export const emptyRegistryFilters: RegistryFilters = {
  category: "all",
  department: "all",
  employee: "",
  employeeId: "",
  from: "",
  source: "all",
  status: "all",
  to: "",
  year: "all",
};

function firstValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function validDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/u.test(value);
}

export function parseRegistrySearchParams(
  params: Record<string, string | string[] | undefined>,
): RegistryFilters {
  const year = firstValue(params.year);
  return {
    category: firstValue(params.category) || "all",
    department: firstValue(params.department) || "all",
    employee: firstValue(params.employee).slice(0, 200),
    employeeId: firstValue(params.employeeId).slice(0, 200),
    from: validDate(firstValue(params.from)) ? firstValue(params.from) : "",
    source: firstValue(params.source) || "all",
    status: firstValue(params.status) || "all",
    to: validDate(firstValue(params.to)) ? firstValue(params.to) : "",
    year: /^\d{4}$/u.test(year) ? year : "all",
  };
}

export function buildRegistryApiQuery(
  filters: RegistryFilters,
  offset = 0,
): string {
  const query = new URLSearchParams({
    kind: "leave",
    limit: String(PAGE_SIZE),
    offset: String(offset),
    view: "all",
  });
  if (filters.category !== "all") query.set("category", filters.category);
  if (filters.department !== "all") {
    query.set("department", filters.department);
  }
  if (filters.employeeId) query.set("employeeId", filters.employeeId);
  else if (filters.employee.trim()) {
    query.set("employee", filters.employee.trim());
  }
  if (filters.source !== "all") query.set("source", filters.source);
  if (filters.status !== "all") query.set("status", filters.status);

  if (filters.year !== "all") {
    query.set("from", `${filters.year}-01-01`);
    query.set("to", `${filters.year}-12-31`);
  } else {
    if (filters.from) query.set("from", filters.from);
    if (filters.to) query.set("to", filters.to);
  }
  return query.toString();
}
