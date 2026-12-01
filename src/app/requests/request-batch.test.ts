import { expect, it, vi } from "vitest";
import { parseRequestListPayload } from "@/lib/domain/approval-ui";
import { collectMatchingRequests, runRequestBatch } from "./request-batch";

const row = (id: string, extra = {}) => ({
  id,
  employeeName: id,
  status: "pending",
  version: 7,
  allowedActions: ["approve"],
  ...extra,
});

it("selects every filtered page and excludes deferred and completed requests", async () => {
  const fetcher = vi.fn<typeof fetch>();
  fetcher.mockResolvedValueOnce(
    Response.json({
      data: {
        requests: Array.from({ length: 250 }, (_, i) => row(`r${i}`)),
        total: 253,
      },
    }),
  );
  fetcher.mockResolvedValueOnce(
    Response.json({
      data: {
        requests: [
          row("last"),
          row("held", { reviewLater: { since: "2026-11-17", note: "later" } }),
          row("approved", { status: "approved" }),
        ],
        total: 253,
      },
    }),
  );
  const selected = await collectMatchingRequests(
    "view=all&category=annual_leave&department=reception&from=2027-03-01&offset=50",
    "director",
    false,
    fetcher,
  );
  expect(selected).toHaveLength(251);
  expect(selected.at(-1)?.id).toBe("last");
  const second = new URL(String(fetcher.mock.calls[1]![0]), "http://localhost")
    .searchParams;
  expect(Object.fromEntries(second)).toMatchObject({
    offset: "250",
    category: "annual_leave",
    department: "reception",
    from: "2027-03-01",
  });
});

it("approves the frozen versions, reports partial failures and never submits a held request", async () => {
  const requests = parseRequestListPayload({
    requests: [
      row("ok"),
      row("stale"),
      row("balance"),
      row("held", { reviewLater: { since: "2026-11-17", note: "later" } }),
    ],
  }).items;
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: {} }))
    .mockResolvedValueOnce(
      Response.json(
        { error: { message: "The request changed" } },
        { status: 409 },
      ),
    )
    .mockResolvedValueOnce(
      Response.json(
        { error: { message: "Insufficient balance" } },
        { status: 422 },
      ),
    );
  const results = await runRequestBatch(
    requests,
    "approve",
    "Reviewed",
    {},
    vi.fn(),
    fetcher,
  );
  expect(results.map((r) => r.ok)).toEqual([true, false, false, false]);
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(JSON.parse(String(fetcher.mock.calls[0]![1]!.body))).toEqual({
    action: "approve",
    version: 7,
    note: "Reviewed",
  });
  expect(results[2]?.message).toBe("Insufficient balance");
});

it("stops after an uncertain network result without claiming it was not saved", async () => {
  const requests = parseRequestListPayload({
    requests: [row("one"), row("two")],
  }).items;
  const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("network"));
  const results = await runRequestBatch(
    requests,
    "approve",
    "",
    {},
    vi.fn(),
    fetcher,
  );
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(results[0]?.message).toContain("check whether it was saved");
  expect(results[1]?.message).toContain("Not attempted");
});
