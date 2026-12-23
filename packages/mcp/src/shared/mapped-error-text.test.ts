import { describe, expect, it } from "bun:test";
import { mcpMappedErrorResult } from "../tools/shared.js";
import type { MappedError } from "./mapped-error.js";
import {
  formatMappedErrorText,
  withIndexingRetryAction,
} from "./mapped-error-text.js";

const pending: MappedError = {
  code: "INDEXING",
  message: "Internal indexing message",
  retryable: true,
  details: {
    indexingRef: "opaque-progress",
    indexingEstimates: [
      {
        kind: "REPOSITORY",
        targets: ["npm:express@1.0.3"],
        estimate: { lowerSeconds: 33, upperSeconds: 85, elapsedSeconds: 90 },
      },
    ],
  },
};
describe("readable mapped error content", () => {
  it("shows single-target preparation once while preserving JSON diagnostics and path facts", () => {
    const mapped: MappedError = {
      code: "INDEXING",
      message: "Internal preparation detail",
      retryable: true,
      details: {
        targetIssues: [
          {
            target: "npm:express",
            reason: "repository_indexing",
            file_path: "lib/express.js",
          },
        ],
        indexingEstimate: { lowerSeconds: 33, upperSeconds: 85 },
        hint: "npm:express: repository is being indexed; path lib/express.js",
      },
    };
    const before = structuredClone(mapped);
    const output = formatMappedErrorText(
      withIndexingRetryAction(mapped, "grep", "mcp"),
      {
        indexingOutcome: "No matches available yet.",
      },
    );
    expect(output).toContain("npm:express (indexing, estimated total: 33-85s)");
    expect(output.match(/npm:express/g)).toHaveLength(1);
    expect(output).toContain("Path: lib/express.js");
    expect(output).not.toContain("repository is being indexed");
    expect(mapped).toEqual(before);
  });
  it("labels an unknown preparation kind by input position without claiming repository indexing", () => {
    const output = formatMappedErrorText({
      code: "INDEXING",
      message: "Pending",
      retryable: true,
      details: {
        targetIssues: [{ input_index: 1, reason: "future_reason" }],
        hint: "Target 2: target is being prepared",
      },
    });
    expect(output).toContain("Target 2 (preparing, no estimate available)");
    expect(output).not.toContain("future_reason");
    expect(output).not.toContain("indexing,");
  });
  it("uses readable default and explicit text, keeping JSON opt-in and host actions", () => {
    const mapped: MappedError = {
      code: "AUTH_REQUIRED",
      message: "Authentication required.",
      retryable: false,
    };
    for (const format of [undefined, "text"] as const) {
      const result = mcpMappedErrorResult(
        mapped,
        { authAction: "Authenticate with this host." },
        format,
      );
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toBe(
        "Authentication required.\n\nAuthenticate with this host.",
      );
    }
    const result = mcpMappedErrorResult(
      mapped,
      { authAction: "Authenticate with this host." },
      "json",
    );
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      error: "Authentication required.",
      code: "AUTH_REQUIRED",
      retryable: false,
      details: { action: "Authenticate with this host." },
    });
  });
  it("keeps pending evidence on one row, hides progress scaffolding and does not subtract elapsed", () => {
    const mapped = withIndexingRetryAction(pending, "read", "mcp", {
      maxWaitMs: 60000,
    });
    const output = formatMappedErrorText(mapped, {
      width: 160,
      indexingOutcome: "This content is not available yet.",
    });
    expect(output).toContain(
      "npm:express@1.0.3 (indexing, estimated total: 33-85s, elapsed: 90s)",
    );
    expect(output).toEndWith("Retry this read with wait_timeout_ms=60000.");
    expect(output).not.toContain("opaque-progress");
    expect(output).not.toContain("Internal indexing");
    expect(pending.details?.action).toBeUndefined();
    expect(
      JSON.parse(
        mcpMappedErrorResult(mapped, undefined, "json").content[0]!.text,
      ).details.indexingRef,
    ).toBe("opaque-progress");
  });
  it("uses singular metadata, no-history defaults and native milliseconds without fabricated entries", () => {
    const singular: MappedError = {
      code: "INDEXING",
      message: "Indexing",
      details: { indexingEstimate: { lowerSeconds: 33, upperSeconds: 85 } },
    };
    expect(
      withIndexingRetryAction(singular, "list", "cli").details?.action,
    ).toBe("Retry this list with --wait 100000.");
    expect(
      withIndexingRetryAction(singular, "search", "cli", {
        maxWaitMs: 120000,
      }).details?.action,
    ).toBe("Retry this search with --wait 100000.");
    const empty = withIndexingRetryAction(
      { code: "INDEXING", message: "Indexing" },
      "list",
      "mcp",
      { maxWaitMs: 120000, hasAfter: true },
    );
    expect(empty.details?.action).toBe(
      "Retry this list with wait_timeout_ms=30000. Omit after.",
    );
    expect(empty.details?.indexingEstimates).toBeUndefined();
    expect(formatMappedErrorText(empty)).toContain("no estimate available");
  });
  it("keeps backend hints/alternatives and sanitizes controls with hanging bullet wrapping", () => {
    const output = formatMappedErrorText(
      {
        ...pending,
        details: {
          ...pending.details,
          availableVersions: [{ version: "1.0.2", ref: "v1.0.2" }],
          hint: "Use a specific available ref.\u001b[31m",
        },
      },
      { width: 50 },
    );
    expect(output).toContain("Indexed alternatives: versions/refs 1.0.2");
    expect(output).toContain("Use a specific available ref.");
    expect(output).not.toContain("\u001b");
    expect(output.split("\n").some((line) => line.startsWith("    "))).toBe(
      true,
    );
  });
  it("lists overlapping repository refs once while retaining package versions and JSON evidence", () => {
    const mapped: MappedError = {
      code: "INDEXING",
      message: "Indexing",
      details: {
        availableVersions: [
          { ref: "rel_2_0_0" },
          { ref: "rel_2_0_1" },
          { version: "2.0.0", ref: "rel_2_0_0" },
        ],
        availableRefs: [{ ref: "rel_2_0_0" }],
      },
    };
    const text = formatMappedErrorText(mapped);
    expect(text).toContain(
      "Indexed alternatives: versions/refs rel_2_0_1, 2.0.0",
    );
    expect(text).toContain("refs rel_2_0_0");
    expect(text.match(/rel_2_0_0/g)).toHaveLength(1);
    const json = JSON.parse(
      mcpMappedErrorResult(mapped, undefined, "json").content[0]!.text,
    );
    expect(json.details.availableVersions).toEqual(
      mapped.details!.availableVersions,
    );
    expect(json.details.availableRefs).toEqual(mapped.details!.availableRefs);
    const refsOnly = formatMappedErrorText({
      ...mapped,
      details: {
        availableVersions: [{ ref: "rel_2_0_0" }],
        availableRefs: [{ ref: "rel_2_0_0" }],
      },
    });
    expect(refsOnly).not.toContain("versions/refs:");
    expect(refsOnly).toContain("refs rel_2_0_0");
  });
});

describe("readable non-indexing recovery", () => {
  it("keeps a complete list once, preserving the retry and full JSON refs", () => {
    const commit = "a".repeat(40);
    const mapped: MappedError = {
      code: "VERSION_NOT_FOUND",
      message: "Missing. Indexed alternatives: 2.0.0, 1.0.0. Choose one.",
      details: {
        side: "to",
        action: 'Retry code_diff with to="2.0.0".',
        availableVersions: [
          { version: "2.0.0", ref: commit },
          { version: "1.0.0", ref: "v1" },
        ],
      },
    };
    const text = formatMappedErrorText(mapped);
    expect(text).toContain("Indexed alternatives: 2.0.0, 1.0.0.");
    expect(text).not.toContain("Available versions/refs:");
    expect(text).toContain("Comparison side: to");
    expect(text).toEndWith('Retry code_diff with to="2.0.0".');
    const json = JSON.parse(
      mcpMappedErrorResult(mapped, undefined, "json").content[0]!.text,
    );
    expect(json.details.availableVersions[0].ref).toBe(commit);
    const partial = formatMappedErrorText({
      ...mapped,
      message: "Indexed alternatives: 2.0.0, 1.0.01.",
    });
    expect(partial).toContain("Available versions/refs: 2.0.0, 1.0.0");
    const mixed = formatMappedErrorText({
      ...mapped,
      message: "Missing.",
      details: {
        ...mapped.details,
        availableVersions: [{ version: "2.0.0", ref: commit }, { ref: "main" }],
      },
    });
    expect(mixed).toContain("Available versions/refs: 2.0.0, main");
    expect(partial).not.toContain(commit);
  });

  it("keeps a ref-only choice when the retry uses a published version", () => {
    const text = formatMappedErrorText({
      code: "VERSION_NOT_FOUND",
      message: "Missing.",
      details: {
        side: "to",
        availableVersions: [{ ref: "main" }],
        publishedVersions: ["2.0.0", "1.0.0"],
        action: 'Retry code_diff with to="2.0.0".',
      },
    });
    expect(text).toContain("Available versions/refs: main");
    expect(text).toEndWith('Retry code_diff with to="2.0.0".');
  });

  it("shows package versions without claiming they are indexed", () => {
    const text = formatMappedErrorText({
      code: "VERSION_NOT_FOUND",
      message: "Version was not found.",
      details: {
        side: "from",
        availableVersions: [{ version: "1.0.2", ref: "release-1" }],
        refKinds: ["BRANCH", "TAG"],
      },
    });
    expect(text).toContain("Available versions/refs: 1.0.2");
    expect(text).not.toContain("release-1");
    expect(text).not.toContain("Indexed");
    expect(text).toContain("Matching ref types: BRANCH, TAG");
  });
  it("renders supplied retry timing without exposing a millisecond field name", () => {
    const mapped: MappedError = {
      code: "RATE_LIMITED",
      message: "Request rate limited.",
      retryable: true,
      details: { retryAfterMs: 12001 },
    };
    expect(formatMappedErrorText(mapped)).toEndWith("Try again in 13 seconds.");
    expect(
      JSON.parse(
        mcpMappedErrorResult(mapped, undefined, "json").content[0]!.text,
      ).details.retryAfterMs,
    ).toBe(12001);
  });
});

describe("retryable text errors", () => {
  it.each(["NETWORK", "TIMEOUT", "BACKEND_ERROR"] as const)(
    "retains actionable retryability for %s",
    (code) => {
      const mapped: MappedError = {
        code,
        message: "Request failed.",
        retryable: true,
      };
      expect(formatMappedErrorText(mapped)).toEndWith("Try again.");
      expect(
        formatMappedErrorText({ ...mapped, retryable: false }),
      ).not.toContain("Try again.");
      expect(
        formatMappedErrorText({
          ...mapped,
          details: { action: "Use the host recovery action." },
        }),
      ).toEndWith("Use the host recovery action.");
    },
  );
  it("keeps unlabelled preparation a consistent bullet rather than a stray sentence", () => {
    const text = formatMappedErrorText(
      withIndexingRetryAction(
        { code: "INDEXING", message: "Indexing" },
        "read",
        "mcp",
      ),
    );
    expect(text).toContain(
      "Preparing:\n  - Source (indexing, no estimate available)",
    );
  });
});

describe("existing retry advice", () => {
  it.each([
    ["TIMEOUT", "Request to GitHits timed out. Try again."],
    ["BACKEND_ERROR", "Server error (503). Try again shortly."],
  ] as const)("does not repeat %s retry prose", (code, message) => {
    expect(formatMappedErrorText({ code, message, retryable: true })).toBe(
      message,
    );
  });
  it("retains a backend retry hint without adding generic advice", () => {
    const text = formatMappedErrorText({
      code: "NETWORK",
      message: "Request failed.",
      retryable: true,
      details: { hint: "Retry after reconnecting." },
    });
    expect(text).toBe("Request failed.\n\nRetry after reconnecting.");
  });
});

it.each([
  "Repository provider rate limit exceeded; retry after the limit resets.",
  "Please retry later.",
])("shows supplied retry timing despite backend advice: %s", (message) => {
  const text = formatMappedErrorText({
    code: "RATE_LIMITED",
    message,
    retryable: true,
    details: {
      rateLimitScope: "repository_provider",
      retryAfterMs: 12501,
      retryAfterSeconds: 99,
      action: "Retry this read after reset.",
    },
  });
  expect(text.replace(/\s+/g, " ")).toContain(
    `${message.replace(/; retry after the limit resets\.$/, ".")} Try again in 13 seconds.`,
  );
  expect(text).toContain("Retry this read after reset.");
});
it("keeps numeric retry advice once when already in the backend message", () => {
  expect(
    formatMappedErrorText({
      code: "RATE_LIMITED",
      message: "Rate limited. Try again in 13 seconds.",
      retryable: true,
      details: { retryAfterSeconds: 12.501 },
    }),
  ).toBe("Rate limited. Try again in 13 seconds.");
});

for (const width of [20, 80]) {
  it.each(["message", "hint", "action", "hint-and-action"] as const)(
    `keeps existing timed advice once before wrapping width=${width} in %s`,
    (source) => {
      const advice = "Try again in 13 seconds.";
      const longText = `The repository provider cannot serve the requested source metadata until its request budget resets. ${advice}`;
      const action = `read target=npm:example path=src/index.ts; ${advice}`;
      const details = {
        retryAfterSeconds: 12.501,
        ...(source === "hint" ? { hint: longText } : {}),
        ...(source === "action" ? { action } : {}),
        ...(source === "hint-and-action" ? { hint: action, action } : {}),
      };
      const text = formatMappedErrorText(
        {
          code: "RATE_LIMITED",
          retryable: true,
          message:
            source === "message" ? longText : "Provider request unavailable.",
          details,
        },
        { width },
      );
      expect(
        text.replace(/\s+/g, " ").match(/Try again in 13 seconds\./g),
      ).toHaveLength(1);
      if (source === "message" || source === "hint") {
        if (width === 20) expect(text).not.toContain(advice);
      } else expect(text).toContain(action);
    },
  );
}

it.each([0, 800, 1000])(
  "formats known %sms delay as immediate or singular retry timing",
  (ms) => {
    const advice = ms === 0 ? "Try again now." : "Try again in 1 second.";
    const mapped: MappedError = {
      code: "RATE_LIMITED",
      message: "Provider limit reached; retry after reset.",
      retryable: true,
      details: { retryAfterMs: ms },
    };
    expect(formatMappedErrorText(mapped)).toEndWith(advice);
    expect(
      formatMappedErrorText({ ...mapped, retryable: false }),
    ).not.toContain(advice);
    expect(
      formatMappedErrorText({ ...mapped, message: `Rate limited. ${advice}` }),
    ).toBe(`Rate limited. ${advice}`);
  },
);

for (const source of ["message", "hint", "action"] as const) {
  it(`deduplicates known immediate retry advice in unwrapped ${source}`, () => {
    const advice = "Try again now.";
    const prose = `The provider request budget has reset and this repository request is available again. ${advice}`;
    const action = `Retry read target=npm:example path=index.ts. ${advice}`;
    const text = formatMappedErrorText(
      {
        code: "RATE_LIMITED",
        retryable: true,
        message: source === "message" ? prose : "Provider limit reached.",
        details: {
          retryAfterMs: 0,
          ...(source === "hint" ? { hint: prose } : {}),
          ...(source === "action" ? { action } : {}),
        },
      },
      { width: 10 },
    );
    expect(text.replace(/\s+/g, " ").match(/Try again now\./g)).toHaveLength(1);
    if (source === "action") expect(text).toContain(action);
    else expect(text).not.toContain(advice);
  });
}

it("renders one compact provider outcome and retry sentence", () => {
  const mapped: MappedError = {
    code: "RATE_LIMITED",
    message:
      "Repository provider rate limit exceeded; retry after the limit resets.",
    retryable: true,
    details: { rateLimitScope: "repository_provider", retryAfterMs: 12501 },
  };
  expect(formatMappedErrorText(mapped, { width: 80 })).toBe(
    "Repository provider rate limit exceeded. Try again in 13 seconds.",
  );
  const narrow = formatMappedErrorText(mapped, { width: 30 });
  expect(narrow.replace(/\s+/g, " ")).toBe(
    "Repository provider rate limit exceeded. Try again in 13 seconds.",
  );
  expect(narrow.split("\n").every((line) => line.length <= 30)).toBe(true);
});
it("retains distinct backend details when compacting provider retry text", () => {
  const message =
    "Repository provider rate limit exceeded for https://github.com/example/repo; retry after the limit resets.";
  const text = formatMappedErrorText(
    {
      code: "RATE_LIMITED",
      message,
      retryable: true,
      details: { rateLimitScope: "repository_provider", retryAfterMs: 0 },
    },
    { width: 120 },
  );
  expect(text).toBe(
    "Repository provider rate limit exceeded for https://github.com/example/repo. Try again now.",
  );
});

it.each([
  "Source unavailable",
  "Source unavailable.",
  "Source unavailable!",
  "Source unavailable?",
])("separates compact recovery advice from sibling message: %s", (message) => {
  const mapped: MappedError = {
    code: "RATE_LIMITED",
    retryable: true,
    message: `Repository provider rate limit exceeded, ${message}`,
    details: { retryAfterMs: 1501 },
  };
  const text = formatMappedErrorText(mapped, { width: 120 });
  expect(text).toBe(
    `${mapped.message}${/[.!?]$/.test(message) ? "" : "."} Try again in 2 seconds.`,
  );
});

it.each([true, false])(
  "advises waiting only on retryable Research 503 (retryable=%j)",
  (retryable) => {
    const text = formatMappedErrorText({
      code: "BACKEND_ERROR",
      message: "Research is temporarily unavailable.",
      retryable,
      details: { status: 503, retryAfterSeconds: 17 },
    });
    expect(text.includes("Try again in 17 seconds.")).toBe(retryable);
  },
);
