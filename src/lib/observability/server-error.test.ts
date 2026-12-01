import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { logServerError } from "@/lib/observability/server-error";

describe("sanitized server error logging", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs only allowlisted error fields and a valid request id", () => {
    const output = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = Object.assign(
      new Error("postgresql://user:secret@example.test/db?token=private"),
      {
        code: "23505",
        constraint_name: "users_email_unique",
        detail: "Key (email)=(private@example.test) already exists",
        query: "select * from private_table",
      },
    );

    logServerError("user.creation_failed", error, {
      requestId: "40f26138-7447-4c86-928c-d9fe235139c3",
    });

    expect(output).toHaveBeenCalledWith({
      error: {
        code: "23505",
        constraint: "users_email_unique",
        name: "Error",
      },
      event: "user.creation_failed",
      requestId: "40f26138-7447-4c86-928c-d9fe235139c3",
    });
    const serialized = JSON.stringify(output.mock.calls);
    expect(serialized).not.toContain("secret");
    expect(serialized).not.toContain("private@example.test");
    expect(serialized).not.toContain("select *");
    expect(serialized).not.toContain("stack");
  });

  it("drops unsafe values and never logs a thrown primitive", () => {
    const output = vi.spyOn(console, "error").mockImplementation(() => {});

    logServerError("invalid event containing private data", "raw secret", {
      requestId: "not-a-safe-request-id?token=private",
    });

    expect(output).toHaveBeenCalledWith({ event: "server.error" });
    expect(JSON.stringify(output.mock.calls)).not.toContain("raw secret");
    expect(JSON.stringify(output.mock.calls)).not.toContain("token=private");
  });
});
