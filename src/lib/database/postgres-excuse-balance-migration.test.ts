import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const migration = fs.readFileSync(
  path.resolve(
    process.cwd(),
    "supabase/migrations/202608030020_monthly_excuse_balances.sql",
  ),
  "utf8",
);

describe("monthly excuse balance migration", () => {
  it("creates fixed monthly accounts, request snapshots, and a ledger", () => {
    expect(migration).toContain("create table public.excuse_balance_accounts");
    expect(migration).toContain(
      "entitlement_minutes smallint not null default 240",
    );
    expect(migration).toContain("create table public.excuse_request_charges");
    expect(migration).toContain("create table public.excuse_balance_ledger");
    expect(migration).toContain(
      "entry_type in ('request_debit', 'request_credit', 'manual_adjustment')",
    );
  });

  it("makes snapshots and ledger entries immutable and idempotent by cycle", () => {
    expect(migration).toContain("excuse_request_charges_immutable_update");
    expect(migration).toContain("excuse_request_charges_immutable_delete");
    expect(migration).toContain("excuse_balance_ledger_immutable_update");
    expect(migration).toContain("excuse_balance_ledger_immutable_delete");
    expect(migration).toContain("excuse_balance_ledger_request_debit_unique");
    expect(migration).toContain(
      "excuse_balance_ledger_request_credit_reversal_unique",
    );
  });

  it("keeps browser roles out of the server-owned accounting tables", () => {
    expect(migration).toContain(
      "alter table public.excuse_balance_accounts enable row level security",
    );
    expect(migration).toContain(
      "alter table public.excuse_request_charges enable row level security",
    );
    expect(migration).toContain(
      "alter table public.excuse_balance_ledger enable row level security",
    );
    expect(migration).toContain(
      "revoke all on function public.validate_excuse_balance_ledger_entry() from public",
    );
  });
});
