import { expect, it } from "bun:test";
import { errorHtml, RETRY_CTA, successHtml } from "./auth-callback-pages.js";

it("expands every authored callback page marker", () => {
  const rendered = [
    successHtml(),
    errorHtml("Sign-in failed."),
    errorHtml("Sign-in failed.", "test_error", RETRY_CTA),
    RETRY_CTA,
  ];
  for (const html of rendered) {
    expect(html).not.toMatch(/\{\{[^}]+\}\}/);
  }
});
