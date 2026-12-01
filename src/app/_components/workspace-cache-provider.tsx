"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import {
  createWorkspaceReadCache,
  type WorkspaceReadCache,
} from "@/app/workspace-read-cache";

const CacheContext = createContext<Map<string, WorkspaceReadCache> | null>(
  null,
);

export function WorkspaceCacheProvider({ children }: { children: ReactNode }) {
  const [caches] = useState(() => new Map<string, WorkspaceReadCache>());
  return (
    <CacheContext.Provider value={caches}>{children}</CacheContext.Provider>
  );
}

export function useWorkspaceReadCache(scope: string) {
  const caches = useContext(CacheContext);
  const [fallback] = useState(createWorkspaceReadCache);
  if (!caches) return fallback;
  if (!caches.has(scope)) {
    // Account/role changes drop the previous account's private reads.
    for (const cache of caches.values()) cache.clear();
    caches.clear();
    caches.set(scope, createWorkspaceReadCache());
  }
  return caches.get(scope)!;
}
