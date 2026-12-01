"use client";

import { WorkspaceLink as Link } from "./workspace-link";
import { useEffect, useState } from "react";
import { useWorkspaceReadCache } from "./workspace-cache-provider";

export function SubmissionNotice({
  badge = false,
  scope,
}: {
  badge?: boolean;
  scope: string;
}) {
  const readCache = useWorkspaceReadCache(scope);
  const [count, setCount] = useState(
    () => readCache.get<number>("submission-count") ?? 0,
  );
  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      try {
        const value = await readCache.load("submission-count", async () => {
          const response = await fetch("/api/v1/submissions/summary", {
            cache: "no-store",
          });
          if ([401, 403].includes(response.status)) {
            readCache.clear();
            if (!controller.signal.aborted) setCount(0);
          }
          if (!response.ok) throw new Error("Submission count unavailable");
          const value: unknown = (await response.json()).data?.open;
          if (
            typeof value !== "number" ||
            !Number.isSafeInteger(value) ||
            value < 0
          )
            throw new Error("Invalid submission count");
          return value;
        });
        if (!controller.signal.aborted) setCount(value);
      } catch {
        /* The submissions page provides actionable errors if unavailable. */
      }
    }
    void refresh();
    const timer = setInterval(() => void refresh(), 60_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("submissions-changed", refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("submissions-changed", refresh);
    };
  }, [readCache]);
  if (!count) return null;
  if (badge)
    return (
      <span
        className="navigation-count submission-count"
        aria-label={`${count} unresolved submissions`}
        title={`${count} unresolved submissions`}
      >
        {count > 99 ? "99+" : count}
      </span>
    );
  return (
    <div className="submission-notice" role="status">
      <span>
        <strong>
          {count} {count === 1 ? "submission needs" : "submissions need"}{" "}
          attention
        </strong>
        <span>Review form errors and processing issues.</span>
      </span>
      <Link href="/submissions">
        Open submission issues <span aria-hidden="true">→</span>
      </Link>
    </div>
  );
}
