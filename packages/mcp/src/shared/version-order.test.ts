import { expect, it } from "bun:test";
import { compareVersionsAscending } from "./version-order.js";

it("sorts releases ascending, with prereleases before their release", () => {
  expect(
    [
      "4.19.2",
      "5.0.0-beta.3",
      "v3.11.0",
      "3.10.0",
      "5.0.0",
      "4.0.0-rc1",
      "4.0.0",
    ].sort(compareVersionsAscending),
  ).toEqual([
    "3.10.0",
    "v3.11.0",
    "4.0.0-rc1",
    "4.0.0",
    "4.19.2",
    "5.0.0-beta.3",
    "5.0.0",
  ]);
});
