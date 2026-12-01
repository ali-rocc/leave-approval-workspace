import { describe, expect, it, vi } from "vitest";
import type { PostgresClient } from "@/lib/database/postgres";
import { confirmAccountEmailChange } from "./email-change-repository";
describe("disabled account confirmation", () => {
  it("does not acquire transaction locks", async () => {
    const begin = vi.fn();
    await expect(
      confirmAccountEmailChange(
        { begin } as unknown as PostgresClient,
        "user",
        "A".repeat(43),
      ),
    ).rejects.toThrow("disabled");
    expect(begin).not.toHaveBeenCalled();
  });
});
