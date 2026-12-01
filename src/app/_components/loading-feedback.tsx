export function LoadingFeedback({
  busy,
  label = "Updating…",
}: {
  busy: boolean;
  label?: string;
}) {
  return (
    <span
      className={`workspace-loading-feedback${busy ? " busy" : ""}`}
      role="status"
      aria-live="polite"
    >
      {busy ? label : ""}
    </span>
  );
}

export function ListSkeleton({
  label,
  rows = 5,
}: {
  label: string;
  rows?: number;
}) {
  return (
    <div className="workspace-list-skeleton" role="status" aria-label={label}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div className="workspace-skeleton-row" key={index} aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
      ))}
    </div>
  );
}
