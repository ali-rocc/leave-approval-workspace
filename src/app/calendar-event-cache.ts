import type { CalendarEvent } from "@/lib/domain/calendar";

// Component-local only: never persisted or shared between users. A short reuse
// window makes back/forward month navigation instant without freezing live data.
export function createCalendarEventCache(now = Date.now) {
  const entries = new Map<
    string,
    { events: CalendarEvent[]; expires: number }
  >();
  const pending = new Map<string, Promise<CalendarEvent[]>>();
  let generation = 0;

  function get(key: string) {
    const entry = entries.get(key);
    if (!entry || entry.expires <= now()) {
      entries.delete(key);
      return undefined;
    }
    entries.delete(key);
    entries.set(key, entry);
    return entry.events;
  }

  function remember(key: string, events: CalendarEvent[]) {
    entries.delete(key);
    entries.set(key, { events, expires: now() + 30_000 });
    while (entries.size > 6) entries.delete(entries.keys().next().value!);
  }

  return {
    get,
    remember,
    clear() {
      generation++;
      entries.clear();
      pending.clear();
    },
    load(key: string, fetchEvents: () => Promise<CalendarEvent[]>) {
      const cached = get(key);
      if (cached) return Promise.resolve(cached);
      const existing = pending.get(key);
      if (existing) return existing;
      const started = generation;
      const request = Promise.resolve()
        .then(fetchEvents)
        .then((events) => {
          if (started === generation) remember(key, events);
          return events;
        })
        .finally(() => {
          if (pending.get(key) === request) pending.delete(key);
        });
      pending.set(key, request);
      return request;
    },
  };
}
