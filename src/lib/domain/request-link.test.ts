import { describe, expect, it } from "vitest";

import { parseRequestLink } from "./request-link";

describe("request action links", () => {
  it("keeps a valid request id and supported confirmation intent", () => {
    expect(parseRequestLink({ id: "request/one", intent: "approve" })).toEqual({
      id: "request/one",
      intent: "approve",
      returnPath: "/requests?id=request%2Fone&intent=approve",
    });
  });

  it("never turns an unsupported intent into an action", () => {
    expect(parseRequestLink({ id: "request-1", intent: "cancel" })).toEqual({
      id: "request-1",
      intent: null,
      returnPath: "/requests?id=request-1",
    });
  });

  it("drops intent when no valid request id is present", () => {
    expect(parseRequestLink({ intent: "reject" })).toEqual({
      id: null,
      intent: null,
      returnPath: "/requests",
    });
  });
});
