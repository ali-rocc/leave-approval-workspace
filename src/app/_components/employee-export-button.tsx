"use client";

import { useState } from "react";

export function EmployeeExportButton({
  employeeId,
  employeeName,
}: {
  employeeId: string;
  employeeName: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/v1/employees/${encodeURIComponent(employeeId)}/export`,
        { cache: "no-store" },
      );
      if (!response.ok) {
        if (response.status === 401)
          throw new Error("Sign in again to export this report.");
        if (response.status === 403)
          throw new Error(
            "Export requires Director or HR Manager access and a completed password change.",
          );
        throw new Error("The report could not be exported. Please try again.");
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `${employeeName.replace(/[^\p{L}\p{N} _.-]/gu, "_").slice(0, 100) || "Employee"}-requests.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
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
        className="edit-email"
        type="button"
        disabled={busy}
        onClick={() => void download()}
        aria-label={`Export Excel for ${employeeName}`}
      >
        {busy ? "Exporting…" : "Export Excel"}
      </button>
      {error ? <small role="alert">{error}</small> : null}
    </span>
  );
}
