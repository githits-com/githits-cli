import { expect, it } from "bun:test";
import { withCleanup } from "./smoke-cleanup.ts";

it("keeps the original rehearsal failure first when cleanup also fails", async () => {
  const launch = new Error("empty PowerShell output");
  const cleanup = new Error("EBUSY");
  await expect(
    withCleanup(
      () => Promise.reject(launch),
      () => Promise.reject(cleanup),
    ),
  ).rejects.toMatchObject({ errors: [launch, cleanup] });
});

it("still fails the rehearsal when only cleanup fails", async () => {
  const cleanup = new Error("EPERM");
  await expect(
    withCleanup(
      () => Promise.resolve(),
      () => Promise.reject(cleanup),
    ),
  ).rejects.toBe(cleanup);
});
