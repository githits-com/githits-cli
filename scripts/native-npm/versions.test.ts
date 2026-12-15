import { expect, it } from "bun:test";
import { versions } from "./versions.ts";

it("keeps candidate and rollback versions strictly increasing", async () => {
  expect(versions("1.2.3")).toEqual({
    control: "1.2.3",
    candidate: "1.2.4",
    rollback: "1.2.5",
  });
  expect(versions("1.2.4-rc.3")).toEqual({
    control: "1.2.4-rc.3",
    candidate: "1.2.4",
    rollback: "1.2.5",
  });
  expect(() => versions("invalid")).toThrow();
});
