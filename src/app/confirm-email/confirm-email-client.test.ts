import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConfirmEmailClient } from "@/app/confirm-email/confirm-email-client";

describe("retired email confirmation links", () => {
  it("explains that old confirmation links cannot change an account", () => {
    const html = renderToStaticMarkup(createElement(ConfirmEmailClient));
    expect(html).toContain("Email changes are disabled");
    expect(html).toContain("no longer valid");
    expect(html).toContain('href="/account"');
    expect(html).not.toContain("<form");
  });
});
