import { describe, expect, it, mock } from "bun:test";
import { createMockExecService } from "../../services/test-helpers.js";
import { hasNativePiMcp, supportsNativePiMcp } from "./pi-native.js";

describe("hasNativePiMcp", () => {
  for (const [output, expected] of [
    ["0.99.0\n", true],
    ["pi 0.100.2", true],
    ["v1.0.0-beta.1", true],
    ["Update available\n\x1b[1m0.99.1\x1b[22m\n", true],
    ["0.98.12", false],
    ["requires node 22.1.0", false],
    ["0.99", false],
    ["", false],
  ] as const) {
    it(`returns ${expected} for ${JSON.stringify(output)}`, () => {
      expect(hasNativePiMcp(output)).toBe(expected);
    });
  }
});

describe("supportsNativePiMcp", () => {
  it("reads the version from either stream", async () => {
    const exec = createMockExecService({
      exec: mock(async () => ({ exitCode: 0, stdout: "", stderr: "0.99.0\n" })),
    });
    expect(await supportsNativePiMcp(exec, "/opt/pi")).toBe(true);
    expect(exec.exec).toHaveBeenCalledWith("/opt/pi", ["--version"], {
      timeoutMs: 5_000,
    });
  });

  it("treats a failed or interrupted check as unsupported", async () => {
    for (const exec of [
      mock(async () => ({ exitCode: 1, stdout: "0.99.0", stderr: "" })),
      mock(async () => {
        throw new Error("timed out");
      }),
    ])
      expect(
        await supportsNativePiMcp(createMockExecService({ exec }), "pi"),
      ).toBe(false);
  });
});
