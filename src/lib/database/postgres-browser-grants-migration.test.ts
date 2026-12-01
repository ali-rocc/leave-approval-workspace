import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const migration = fs.readFileSync(
  path.join(
    process.cwd(),
    "supabase/migrations/202607270014_revoke_browser_function_execution.sql",
  ),
  "utf8",
);

describe("Supabase browser function grants hardening", () => {
  it("revokes current and future public function execution", () => {
    expect(migration).toMatch(
      /revoke execute on all functions in schema public from public, anon, authenticated/i,
    );
    expect(migration).toMatch(
      /alter default privileges in schema public\s+revoke execute on functions from public, anon, authenticated/i,
    );
  });
});
