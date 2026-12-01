"use client";

import { useEffect, useState } from "react";
import { useWorkspaceReadCache } from "./workspace-cache-provider";

export function RequestNotice({ scope }: { scope: string }) {
  const readCache = useWorkspaceReadCache(scope);
  const [count, setCount] = useState(
    () => readCache.get<number>("request-count") ?? 0,
  );

  useEffect(() => {
    const controller = new AbortController();
    let revision = 0;

    function update(value: unknown) {
      if (
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value >= 0
      )
        setCount(value);
    }

    async function refresh() {
      const current = ++revision;
      try {
        const value = await readCache.load("request-count", async () => {
          const response = await fetch("/api/v1/requests?limit=1", {
            cache: "no-store",
          });
          if ([401, 403].includes(response.status)) {
            readCache.clear();
            if (!controller.signal.aborted) setCount(0);
          }
          if (!response.ok) throw new Error("Request count unavailable");
          const payload = await response.json();
          const value: unknown = payload.data?.summary?.actionNeeded;
          if (
            typeof value !== "number" ||
            !Number.isSafeInteger(value) ||
            value < 0
          )
            throw new Error("Invalid request count");
          return value;
        });
        if (current === revision && !controller.signal.aborted) update(value);
      } catch {
        /* The Requests page provides actionable errors if unavailable. */
      }
    }

    function syncSummary(event: Event) {
      // A completed queue refresh already has the role-scoped total, even
      // when the visible list is filtered or on a later page.
      ++revision;
      update((event as CustomEvent<number>).detail);
    }

    void refresh();
    const timer = setInterval(() => void refresh(), 60_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("submissions-changed", refresh);
    window.addEventListener("requests-summary-updated", syncSummary);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("submissions-changed", refresh);
      window.removeEventListener("requests-summary-updated", syncSummary);
    };
  }, [readCache]);

  if (!count) return null;
  const label = `${count} ${count === 1 ? "request needs" : "requests need"} your attention`;
  return (
    <span
      className="navigation-count request-count"
      aria-label={label}
      title={label}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}
