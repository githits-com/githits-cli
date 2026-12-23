import { describe, expect, it } from "bun:test";
import type { ReportLifecycle } from "@githits/core-internal";
import {
  buildLifecyclePayload,
  CUT_REASON_LIMIT,
  FULL_REASON_LIMIT,
  formatCompactLifecycle,
} from "./package-lifecycle-response.js";

/** npm's deprecation reason for tar 7.5.1 (242 characters). */
const TAR_REASON =
  "Old versions of tar are not supported, and contain widely publicized security vulnerabilities, which have been fixed in the current version. Please update. Support for old versions may be purchased (at exorbitant rates) by contacting i@izs.me";

function lifecycle(reason: string, filtered = false): ReportLifecycle {
  return {
    findings: [
      {
        registry: "NPM",
        name: "tar",
        version: "7.5.1",
        kind: "DEPRECATED",
        category: "DEPRECATION",
        scope: "RELEASE",
        reason,
        source: "registry metadata",
        reasonCodes: [],
      },
    ],
    retainedWarnings: [],
    contentSafety: { filtered },
  } as unknown as ReportLifecycle;
}

function compact(
  reason: string,
  surface: "cli" | "mcp" = "cli",
  filtered = false,
): { text: string; reason?: string; truncated?: true } {
  const payload = buildLifecyclePayload(lifecycle(reason, filtered));
  const finding = payload?.findings?.[0];
  return {
    // Unwrap so assertions read the reason as one line.
    text: formatCompactLifecycle(payload, 80, surface).replace(/\s+/g, " "),
    reason: finding?.reason,
    truncated: finding?.reasonTruncated,
  };
}

describe("compact lifecycle reasons", () => {
  it("prints a short reason in full", () => {
    const result = compact("Use ky instead.");
    expect(result.text).toBe("Deprecated: Use ky instead.");
    expect(result.truncated).toBeUndefined();
  });

  it("prints a real reason of about four lines in full", () => {
    const result = compact(TAR_REASON);
    expect(result.text).toBe(`Deprecated: ${TAR_REASON}`);
    expect(result.text).not.toContain("Full reason");
    expect(result.truncated).toBeUndefined();
  });

  it("cuts a long reason at its last sentence end with an inline pointer", () => {
    const reason = `${TAR_REASON}. ${"More context follows here. ".repeat(4).trim()}`;
    expect(Array.from(reason).length).toBeGreaterThan(FULL_REASON_LIMIT);
    const result = compact(reason);
    const kept = "Please update.";
    expect(result.reason).toEndWith(kept);
    expect(Array.from(result.reason ?? "").length).toBeLessThanOrEqual(
      CUT_REASON_LIMIT,
    );
    expect(result.truncated).toBe(true);
    expect(result.text).toEndWith(`${kept} Full reason: --verbose.`);
  });

  it("cuts a long reason without a sentence end at a word boundary", () => {
    const reason = "word ".repeat(100).trim();
    const result = compact(reason);
    expect(result.reason).toBe(`${"word ".repeat(48).trim()}...`);
    expect(result.text).toEndWith("word... Full reason: --verbose.");
  });

  it("spells the pointer for MCP and keeps the filtered notice", () => {
    const result = compact("word ".repeat(100).trim(), "mcp", true);
    expect(result.text).toEndWith(
      "word... Full reason: verbose=true. Publisher text filtered.",
    );
    expect(result.text).not.toContain("--verbose");
  });
});
