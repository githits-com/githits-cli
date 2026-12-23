import { describe, expect, it } from "bun:test";
import { parseUpgradeReviewTarget } from "./upgrade-review-target.js";

describe("parseUpgradeReviewTarget", () => {
  it.each([
    ["npm:zod", { registry: "npm", name: "zod" }],
    ["npm: @s/p ", { registry: "npm", name: "@s/p" }],
    [
      "npm:@s/p@1.2.0..1.3.0",
      { registry: "npm", name: "@s/p", range: { from: "1.2.0", to: "1.3.0" } },
    ],
    [
      "pypi: Django@5..99",
      { registry: "pypi", name: "Django", range: { from: "5", to: "99" } },
    ],
    [
      "vcpkg:openssl@1#2..99",
      { registry: "vcpkg", name: "openssl", range: { from: "1#2", to: "99" } },
    ],
  ])("parses %s", (value, expected) => {
    expect(parseUpgradeReviewTarget(value)).toEqual(expected);
  });

  it.each([
    "zod",
    "npm:",
    "npm:zod@4.4.3",
    "npm:zod@1...2",
    "npm:zod@1..2..3",
    "npm:zod@1@2..3",
    "npm:zod@..2",
    "npm:zod@1..",
  ])("rejects %s", (value) => {
    expect(parseUpgradeReviewTarget(value)).toBeNull();
  });
});
