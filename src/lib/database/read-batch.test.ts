import { afterEach, describe, expect, it, vi } from "vitest";
import { readBatch } from "./read-batch";
afterEach(() => vi.unstubAllEnvs());

describe("independent database reads", () => {
  it.each([5432, 6543])(
    "uses the connection mode on port %s safely",
    async (port) => {
      vi.stubEnv(
        "SUPABASE_DATABASE_URL",
        `postgresql://test:synthetic@aws-0-example.pooler.supabase.com:${port}/postgres`,
      );
      let release!: (value: number) => void;
      const first = new Promise<number>((resolve) => {
        release = resolve;
      });
      const second = vi.fn(async () => "second");
      const batch = readBatch([() => first, second]);
      expect(second).toHaveBeenCalledTimes(port === 5432 ? 1 : 0);
      release(1);
      expect(await batch).toEqual([1, "second"]);
      expect(second).toHaveBeenCalledTimes(1);
    },
  );

  it("propagates read failures without executing later transaction-mode reads", async () => {
    vi.stubEnv(
      "SUPABASE_DATABASE_URL",
      "postgresql://test:synthetic@aws-0-example.pooler.supabase.com:6543/postgres",
    );
    const next = vi.fn(async () => 2);
    await expect(
      readBatch([
        async () => {
          throw new Error("Read failed");
        },
        next,
      ]),
    ).rejects.toThrow("Read failed");
    expect(next).not.toHaveBeenCalled();
  });
});
