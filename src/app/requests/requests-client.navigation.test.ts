import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Exercise the client callbacks and resulting rendered state without a DOM.
// Effects are flushed explicitly so tests never issue real application writes.
const hooks = vi.hoisted(() => ({
  values: [] as unknown[],
  cursor: 0,
  effects: [] as Array<() => void | (() => void)>,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values))
      hooks.values[index] = typeof initial === "function" ? initial() : initial;
    return [
      hooks.values[index],
      (next: unknown) => {
        hooks.values[index] =
          typeof next === "function" ? next(hooks.values[index]) : next;
      },
    ];
  },
  useRef: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = { current: initial };
    return hooks.values[index];
  },
  useMemo: (calculate: () => unknown) => calculate(),
  useCallback: (callback: unknown) => callback,
  useEffect: (setup: () => void | (() => void)) => hooks.effects.push(setup),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/app/_components/workspace-cache-provider", () => ({
  useWorkspaceReadCache: () => readCache,
}));

import { RequestsClient } from "./requests-client";
import { createWorkspaceReadCache } from "@/app/workspace-read-cache";
import { parseRequestListPayload } from "@/lib/domain/approval-ui";
let readCache = createWorkspaceReadCache();

type Element = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Element["props"]>(node)) return [];
  return [node, ...elements(node.props.children)];
}
function text(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  return isValidElement<Element["props"]>(node)
    ? text(node.props.children)
    : "";
}
function render(overrides: Partial<Parameters<typeof RequestsClient>[0]> = {}) {
  hooks.cursor = 0;
  hooks.effects = [];
  return RequestsClient({
    initialUser: {
      id: "director",
      name: "Test Director",
      email: "director@example.test",
      role: "director",
      mustChangePassword: false,
    },
    initialRequestId: "r1",
    queueToolsEnabled: true,
    ...overrides,
  });
}
function button(tree: ReactNode, label: string) {
  const found = elements(tree).find(
    (node) =>
      node.type === "button" && text(node.props.children).startsWith(label),
  );
  expect(found, `Button ${label}`).toBeDefined();
  return found!;
}
function invoke(node: Element, prop: string, ...args: unknown[]) {
  const callback = node.props[prop];
  if (typeof callback !== "function") throw new Error(`Missing ${prop}`);
  return callback(...args);
}

const pending = {
  id: "r1",
  employeeName: "Test Employee",
  status: "pending",
  version: 1,
  startDate: "2026-12-01",
  endDate: "2026-12-02",
  allowedActions: ["approve", "reject"],
};
let actionStatus = "approved";
let listTotal = 80;
const fetcher = vi.fn<typeof fetch>();
beforeEach(() => {
  readCache = createWorkspaceReadCache();
  hooks.values = [];
  vi.useFakeTimers();
  vi.stubGlobal("window", { setTimeout, clearTimeout, dispatchEvent: vi.fn() });
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockReset();
  actionStatus = "approved";
  listTotal = 80;
  fetcher.mockImplementation(async (input, init) => {
    const url = String(input);
    if (init?.method === "POST")
      return Response.json({
        data: { request: { ...pending, status: actionStatus, version: 2 } },
      });
    if (url.startsWith("/api/v1/requests?"))
      return Response.json({ data: { requests: [pending], total: listTotal } });
    if (url === "/api/v1/users") return Response.json({ data: { users: [] } });
    return Response.json({ data: { request: pending } });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function openQueue(section: string) {
  let tree = render();
  for (const effect of [...hooks.effects]) effect();
  await vi.runAllTimersAsync();
  tree = render();
  invoke(button(tree, section), "onClick");
  return render();
}

describe("decisions preserve the current request section", () => {
  it.each(["approve", "reject"])(
    "stays in Pending after %s, preserving other filters and the current page",
    async (action) => {
      actionStatus = action === "approve" ? "approved" : "rejected";
      let tree = await openQueue("Pending");
      const department = elements(tree).find(
        (node) =>
          node.type === "select" &&
          text(node.props.children).includes("All departments"),
      )!;
      invoke(department, "onChange", { target: { value: "reception" } });
      tree = render();
      invoke(button(tree, "Next"), "onClick");
      tree = render();
      const drawer = elements(tree).find(
        (node) => typeof node.props.onAction === "function",
      )!;
      await invoke(drawer, "onAction", action, "Reviewed", {
        balanceVerified: false,
        coverageConfirmed: false,
      });
      tree = render();
      expect(button(tree, "Pending").props.className).toBe("active");
      expect(
        button(tree, actionStatus === "approved" ? "Approved" : "Rejected")
          .props.className,
      ).not.toBe("active");
      const listCalls = fetcher.mock.calls.filter(([url]) =>
        String(url).startsWith("/api/v1/requests?"),
      );
      const query = new URL(String(listCalls.at(-1)![0]), "http://localhost")
        .searchParams;
      expect(Object.fromEntries(query)).toMatchObject({
        view: "all",
        status: "pending",
        department: "reception",
        offset: "50",
      });
    },
  );

  it("stays in Action needed after a decision", async () => {
    let tree = await openQueue("Action needed");
    await invoke(
      elements(tree).find((node) => typeof node.props.onAction === "function")!,
      "onAction",
      "approve",
      "",
      {},
    );
    tree = render();
    expect(button(tree, "Action needed").props.className).toBe("active");
    expect(button(tree, "Approved").props.className).not.toBe("active");
  });

  it("steps back within Pending when the last row on a later page is removed", async () => {
    let tree = await openQueue("Pending");
    invoke(button(tree, "Next"), "onClick");
    tree = render();
    listTotal = 50;
    await invoke(
      elements(tree).find((node) => typeof node.props.onAction === "function")!,
      "onAction",
      "approve",
      "",
      {},
    );
    tree = render();
    expect(button(tree, "Pending").props.className).toBe("active");
    expect(button(tree, "Previous").props.disabled).toBe(true);
  });
});

describe("smooth request loading", () => {
  it("shows server-provided rows immediately without fetching the same list again", async () => {
    const props = {
      initialRequestId: null,
      initialList: parseRequestListPayload({
        data: { requests: [pending], total: 1 },
      }),
      initialListUpdatedAt: Date.now(),
    };
    const tree = render(props);
    expect(text(tree)).toContain("Test Employee");
    for (const effect of [...hooks.effects]) effect();
    await vi.runAllTimersAsync();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("keeps visible rows during a filter change and ignores an older response", async () => {
    let tree = render({ initialRequestId: null });
    for (const effect of [...hooks.effects]) effect();
    await vi.runAllTimersAsync();
    tree = render({ initialRequestId: null });
    expect(text(tree)).toContain("Test Employee");

    let finishPending!: (response: Response) => void;
    let finishApproved!: (response: Response) => void;
    fetcher.mockImplementation(
      (input) =>
        new Promise<Response>((resolve) => {
          if (String(input).includes("status=approved"))
            finishApproved = resolve;
          else finishPending = resolve;
        }),
    );
    invoke(button(tree, "Pending"), "onClick");
    tree = render({ initialRequestId: null });
    for (const effect of [...hooks.effects]) effect();
    await vi.runAllTimersAsync();
    expect(text(render({ initialRequestId: null }))).toContain("Test Employee");

    invoke(button(tree, "Approved"), "onClick");
    tree = render({ initialRequestId: null });
    for (const effect of [...hooks.effects]) effect();
    await vi.runAllTimersAsync();
    finishApproved(
      Response.json({
        data: {
          requests: [
            { ...pending, employeeName: "Newest result", status: "approved" },
          ],
          total: 1,
        },
      }),
    );
    await vi.runAllTimersAsync();
    finishPending(
      Response.json({
        data: {
          requests: [{ ...pending, employeeName: "Outdated result" }],
          total: 1,
        },
      }),
    );
    await vi.runAllTimersAsync();
    tree = render({ initialRequestId: null });
    expect(text(tree)).toContain("Newest result");
    expect(text(tree)).not.toContain("Outdated result");

    // Returning to a recently visited type uses its own cached results.
    fetcher.mockClear();
    invoke(button(tree, "Pending"), "onClick");
    tree = render({ initialRequestId: null });
    for (const effect of [...hooks.effects]) effect();
    await vi.runAllTimersAsync();
    expect(fetcher).not.toHaveBeenCalled();
    expect(text(render({ initialRequestId: null }))).toContain(
      "Outdated result",
    );
  });
});
