import { describe, expect, it, vi } from "vitest";
import { createWorkspaceReadCache } from "./workspace-read-cache";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

describe("workspace reads", () => {
  it("shares pending work and reuses it only within the freshness window", async () => {
    let now = 100;
    const cache = createWorkspaceReadCache(() => now);
    const read = vi.fn(async () => ({ total: 5 }));
    const first = cache.load("requests:leave", read);
    expect(cache.load("requests:leave", read)).toBe(first);
    await first;
    await cache.load("requests:leave", read);
    expect(read).toHaveBeenCalledTimes(1);
    now += 20_000;
    await cache.load("requests:leave", read);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not share values between accounts or different filters", async () => {
    const director = createWorkspaceReadCache();
    const manager = createWorkspaceReadCache();
    director.remember("requests:leave", ["private"]);
    expect(manager.get("requests:leave")).toBeUndefined();
    expect(director.get("requests:excuse")).toBeUndefined();
  });

  it("does not cache errors and permits retry", async () => {
    const cache = createWorkspaceReadCache();
    const read = vi
      .fn()
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce(3);
    await expect(cache.load("requests", read)).rejects.toThrow("Offline");
    await expect(cache.load("requests", read)).resolves.toBe(3);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not resurrect a read that was running when a mutation invalidated it", async () => {
    const cache = createWorkspaceReadCache();
    const old = deferred<number>();
    const fresh = deferred<number>();
    const oldLoad = cache.load("requests", () => old.promise);
    cache.clear();
    const newLoad = cache.load("requests", () => fresh.promise);
    old.resolve(5);
    await oldLoad;
    expect(cache.get("requests")).toBeUndefined();
    expect(cache.load("requests", async () => 99)).toBe(newLoad);
    fresh.resolve(4);
    await newLoad;
    expect(cache.get("requests")).toBe(4);
  });

  it("does not replace a fresh summary with a slower background count", async () => {
    const cache = createWorkspaceReadCache();
    const background = deferred<number>();
    const load = cache.load("count", () => background.promise);
    cache.remember("count", 4);
    background.resolve(5);
    await load;
    expect(cache.get("count")).toBe(4);
  });

  it("rejects old prefetched snapshots after decisions and newer reads", () => {
    let now = 10_000;
    const cache = createWorkspaceReadCache(() => now);
    cache.seed("requests", "initial", 9_000);
    expect(cache.get("requests")).toBe("initial");
    cache.clear();
    now = 11_000;
    cache.seed("requests", "before decision", 9_500);
    expect(cache.get("requests")).toBeUndefined();
    cache.remember("requests", "after decision");
    cache.seed("requests", "older page", 10_500);
    expect(cache.get("requests")).toBe("after decision");
    now = 32_000;
    expect(cache.get("requests")).toBeUndefined();
    cache.seed("requests", "expired page", 11_000);
    expect(cache.get("requests")).toBeUndefined();
  });

  it("bounds memory while navigating many different views", () => {
    const cache = createWorkspaceReadCache();
    for (let index = 0; index < 50; index++)
      cache.remember(String(index), index);
    expect(cache.get("0")).toBeUndefined();
    expect(cache.get("9")).toBeUndefined();
    expect(cache.get("10")).toBe(10);
    expect(cache.get("49")).toBe(49);
  });
});
