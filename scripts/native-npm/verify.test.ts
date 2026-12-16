import { expect, it, mock } from "bun:test";
import { checkConcurrentNpx } from "./verify.ts";

const windows = { os: "win32", cpu: "x64" };
const ok = { code: 0, stdout: "githits 1.2.3\r\n", stderr: "" };
const failed = {
  code: 1,
  stdout: "",
  stderr: "npm warn tar TAR_ENTRY_ERROR EPERM",
};

it("runs both cold launches and reports the Windows x64 Node floor limitation", async () => {
  const run = mock(async (_args: string[]) => ok).mockResolvedValueOnce(failed);
  const report = await checkConcurrentNpx({ run }, windows, "20.18.1", "1.2.3");
  expect(run.mock.calls).toEqual([[["--version"]], [["--version"]]]);
  expect(report.status).toBe("failed");
  expect(report.launches).toEqual([
    { code: 1, versionMatches: false, tarEperm: true },
    { code: 0, versionMatches: true, tarEperm: false },
  ]);
  expect(report.note).toContain("EPERM");
});

it("reports success even when npm warns during a successful launch", async () => {
  const run = async () => ({ ...ok, stderr: failed.stderr });
  expect(
    (await checkConcurrentNpx({ run }, windows, "20.18.1", "1.2.3")).status,
  ).toBe("passed");
});

for (const [os, cpu, node] of [
  ["linux", "x64", "20.18.1"],
  ["win32", "arm64", "20.18.1"],
  ["win32", "x64", "20.18.2"],
  ["win32", "x64", "24.22.3"],
] as const) {
  it(`requires both exits and versions on ${os} ${cpu} Node ${node}`, async () => {
    for (const bad of [failed, { ...ok, stdout: "githits 1.2.2" }]) {
      const run = mock(async () => bad).mockResolvedValueOnce(ok);
      await expect(
        checkConcurrentNpx({ run }, { os, cpu }, node, "1.2.3"),
      ).rejects.toThrow();
    }
  });
}

it("propagates launch exceptions even on the affected target", async () => {
  const run = async (): Promise<never> => {
    throw new Error("spawn failed");
  };
  await expect(
    checkConcurrentNpx({ run }, windows, "20.18.1", "1.2.3"),
  ).rejects.toThrow("spawn failed");
});
