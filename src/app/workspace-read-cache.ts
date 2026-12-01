// Memory only, with one instance per signed-in account. Never cache mutations.
export function createWorkspaceReadCache(now = Date.now) {
  const entries = new Map<
    string,
    { value: unknown; expires: number; updated: number }
  >();
  const pending = new Map<string, Promise<unknown>>();
  let generation = 0;
  let invalidatedAt = 0;
  function get<T>(key: string): T | undefined {
    const entry = entries.get(key);
    if (!entry || entry.expires <= now()) {
      entries.delete(key);
      return undefined;
    }
    return entry.value as T;
  }
  function remember<T>(key: string, value: T, lifetime = 20_000) {
    entries.delete(key);
    entries.set(key, { value, expires: now() + lifetime, updated: now() });
    while (entries.size > 40) entries.delete(entries.keys().next().value!);
  }
  return {
    get,
    remember,
    seed<T>(key: string, value: T, updatedAt: number) {
      // A prefetched page may arrive after a decision. Never restore that old
      // snapshot over a newer read or an explicitly invalidated cache.
      if (
        updatedAt <= invalidatedAt ||
        updatedAt <= (entries.get(key)?.updated ?? 0)
      )
        return;
      const lifetime = 20_000 - (now() - updatedAt);
      if (lifetime > 0) {
        entries.set(key, {
          value,
          expires: now() + lifetime,
          updated: updatedAt,
        });
        while (entries.size > 40) entries.delete(entries.keys().next().value!);
      }
    },
    clear() {
      generation++;
      invalidatedAt = now();
      entries.clear();
      pending.clear();
    },
    load<T>(key: string, read: () => Promise<T>): Promise<T> {
      const value = get<T>(key);
      if (value !== undefined) return Promise.resolve(value);
      const existing = pending.get(key);
      if (existing) return existing as Promise<T>;
      const started = generation;
      const promise = Promise.resolve()
        .then(read)
        .then((result) => {
          if (started === generation && !entries.has(key))
            remember(key, result);
          return result;
        })
        .finally(() => {
          if (pending.get(key) === promise) pending.delete(key);
        });
      pending.set(key, promise);
      return promise;
    },
  };
}
export type WorkspaceReadCache = ReturnType<typeof createWorkspaceReadCache>;
