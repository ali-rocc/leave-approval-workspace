"use client";

import { useState } from "react";

export function EmployeeRegistryExport({
  employeeIds,
  all,
}: {
  employeeIds: string[];
  all?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function download() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/v1/employees/export", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(all ? { all: true } : { employeeIds }),
      });
      if (!response.ok)
        throw new Error(
          response.status === 401
            ? "Sign in again to export."
            : response.status === 403
              ? "Export requires Director or HR Manager access."
              : "The report could not be exported. Please try again.",
        );
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = all
        ? "employee-registry-requests.xlsx"
        : "selected-employees-requests.xlsx";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The report could not be exported.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="employee-export-control">
      <button
        className="secondary-button"
        type="button"
        disabled={busy || (!all && employeeIds.length === 0)}
        onClick={() => void download()}
      >
        {busy
          ? "Preparing workbook…"
          : all
            ? "Export all employees"
            : `Export selected employees (${employeeIds.length})`}
      </button>
      {error ? <small role="alert">{error}</small> : null}
    </span>
  );
}
