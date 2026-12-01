import { describe, expect, it, vi } from "vitest";
import type { CalendarEvent } from "@/lib/domain/calendar";
import { createCalendarEventCache } from "./calendar-event-cache";

const events = [{ id: "approved-request" }] as CalendarEvent[];

describe("calendar month reuse", () => {
  it("reuses a visited month, but reads fresh data after 30 seconds", async () => {
    let now = 0;
    const cache = createCalendarEventCache(() => now);
    const fetchEvents = vi.fn(async () => events);
    await cache.load("november", fetchEvents);
    await cache.load("december", fetchEvents);
    now = 29_999;
    expect(await cache.load("november", fetchEvents)).toBe(events);
    expect(fetchEvents).toHaveBeenCalledTimes(2);
    now = 30_000;
    await cache.load("november", fetchEvents);
    expect(fetchEvents).toHaveBeenCalledTimes(3);
  });

  it("deduplicates overlapping reads of the same month", async () => {
    const cache = createCalendarEventCache();
    const fetchEvents = vi.fn(async () => events);
    const first = cache.load("november", fetchEvents);
    const second = cache.load("november", fetchEvents);
    expect(second).toBe(first);
    await Promise.all([first, second]);
    expect(fetchEvents).toHaveBeenCalledOnce();
  });

  it("does not retain failed reads or cache across instances", async () => {
    const cache = createCalendarEventCache();
    await expect(
      cache.load("november", async () => {
        throw new Error("offline");
      }),
    ).rejects.toThrow("offline");
    expect(await cache.load("november", async () => events)).toBe(events);
    expect(createCalendarEventCache().get("november")).toBeUndefined();
  });

  it("invalidates in-flight data when refreshed or settings change", async () => {
    const cache = createCalendarEventCache();
    let resolveOld!: (events: CalendarEvent[]) => void;
    const old = new Promise<CalendarEvent[]>((resolve) => {
      resolveOld = resolve;
    });
    const read = cache.load("november", () => old);
    cache.clear();
    const fresh = [{ id: "new-request" }] as CalendarEvent[];
    await cache.load("november", async () => fresh);
    resolveOld(events);
    await read;
    expect(cache.get("november")).toBe(fresh);
  });

  it("bounds memory and remembers empty months", async () => {
    const cache = createCalendarEventCache();
    for (let month = 0; month < 7; month++) cache.remember(String(month), []);
    expect(cache.get("0")).toBeUndefined();
    const fetchEvents = vi.fn(async () => events);
    expect(await cache.load("6", fetchEvents)).toEqual([]);
    expect(fetchEvents).not.toHaveBeenCalled();
  });
});
