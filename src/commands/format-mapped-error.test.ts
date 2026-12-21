import { describe, expect, it } from "bun:test";
import {
  buildCliMappedErrorPayload,
  formatMappedErrorForTerminal,
} from "./format-mapped-error.js";

describe("formatMappedErrorForTerminal", () => {
  it("renders a validation error with a supplied next step", () => {
    const message = "Repository target must be a supported public URL.";
    const action = "Check the repository's public HTTPS clone URL.";
    expect(
      formatMappedErrorForTerminal({
        code: "INVALID_ARGUMENT",
        message,
        retryable: false,
        details: { action },
      }),
    ).toBe(`${message}\n\n${action}`);
  });

  it("indents multiline pending read hints without changing their content", () => {
    expect(
      formatMappedErrorForTerminal({
        code: "INDEXING",
        message: "Target is indexing.",
        retryable: true,
        details: {
          hint: "npm:express: Time spent indexing: 5s.\nNot enough history to estimate indexing time.\nRetry with --wait 30000.",
        },
      }),
    ).toBe(
      "Target is indexing.\n  hint: npm:express: Time spent indexing: 5s.\n    Not enough history to estimate indexing time.\n    Retry with --wait 30000.",
    );
  });
  it("reconstructs CLI terms remediation in terminal output", () => {
    expect(
      formatMappedErrorForTerminal({
        code: "TERMS_ACCEPTANCE_REQUIRED",
        message: "Terms acceptance required.",
        retryable: false,
        details: {
          termsUrl: "https://githits.com/legal/terms-of-service/",
          acceptanceUrl: "https://app.githits.com/settings/privacy",
        },
      }),
    ).toBe(
      "Terms acceptance required. Run `githits settings terms accept`, then retry.",
    );
  });

  it("reconstructs CLI terms remediation in JSON output", () => {
    expect(
      buildCliMappedErrorPayload({
        code: "TERMS_ACCEPTANCE_REQUIRED",
        message: "Terms acceptance required.",
        retryable: false,
        details: {
          termsUrl: "https://githits.com/legal/terms-of-service/",
          acceptanceUrl: "https://app.githits.com/settings/privacy",
        },
      }),
    ).toEqual({
      error:
        "Terms acceptance required. Run `githits settings terms accept`, then retry.",
      code: "TERMS_ACCEPTANCE_REQUIRED",
      retryable: false,
      details: {
        termsUrl: "https://githits.com/legal/terms-of-service/",
        acceptanceUrl: "https://app.githits.com/settings/privacy",
        action: "githits settings terms accept",
      },
    });
  });

  it("formats AUTH_REQUIRED with CLI terminal remediation", () => {
    expect(
      formatMappedErrorForTerminal({
        code: "AUTH_REQUIRED",
        message: "Authentication required.",
        retryable: false,
      }),
    ).toBe("Authentication required. Run `githits login` to authenticate.");
  });

  it("keeps distinct AUTH_REQUIRED messages in terminal output", () => {
    expect(
      formatMappedErrorForTerminal({
        code: "AUTH_REQUIRED",
        message: "GitHits could not accept the authentication token.",
        retryable: false,
        details: { authSource: "server" },
      }),
    ).toBe(
      "GitHits could not accept the authentication token. Re-authenticate with `githits login` or update GITHITS_API_TOKEN if set. If this persists, contact support@githits.com.",
    );
  });

  it("mentions API token recovery for local auth failures", () => {
    expect(
      formatMappedErrorForTerminal({
        code: "AUTH_REQUIRED",
        message: "No local GitHits authentication token found.",
        retryable: false,
        details: { authSource: "local" },
      }),
    ).toBe(
      "No local GitHits authentication token found. Run `githits login` to authenticate or set GITHITS_API_TOKEN.",
    );
  });

  it("leaves CLI JSON auth envelopes neutral", () => {
    expect(
      buildCliMappedErrorPayload({
        code: "AUTH_REQUIRED",
        message: "Authentication required.",
        retryable: false,
      }),
    ).toEqual({
      error: "Authentication required.",
      code: "AUTH_REQUIRED",
      retryable: false,
    });
  });

  it("formats rate limits with provider-neutral retry timing", () => {
    expect(
      formatMappedErrorForTerminal({
        code: "RATE_LIMITED",
        message: "Request limit reached.",
        retryable: true,
        details: { status: 429, retryAfterSeconds: 17 },
      }),
    ).toBe("Request limit reached. Try again in 17 seconds.");
  });

  it("formats rate limits without retry timing", () => {
    expect(
      formatMappedErrorForTerminal({
        code: "RATE_LIMITED",
        message: "Request limit reached.",
        retryable: true,
      }),
    ).toBe("Request limit reached. Try again shortly.");
  });

  it("does not add retry guidance to non-retryable errors", () => {
    expect(
      formatMappedErrorForTerminal({
        code: "RATE_LIMITED",
        message: "Request rejected.",
        retryable: false,
        details: { status: 429, retryAfterSeconds: 17 },
      }),
    ).toBe("Request rejected.");
  });

  it("adds known timing despite generic API retry guidance", () => {
    expect(
      formatMappedErrorForTerminal({
        code: "RATE_LIMITED",
        message: "Please retry later.",
        retryable: true,
        details: { status: 429, retryAfterSeconds: 17 },
      }),
    ).toBe("Please retry later. Try again in 17 seconds.");
  });

  it("formats timeouts with provider-neutral retry guidance", () => {
    expect(
      formatMappedErrorForTerminal({
        code: "TIMEOUT",
        message: "The request timed out.",
        retryable: true,
      }),
    ).toBe("The request timed out. Try again.");
  });

  it("preserves rate-limit metadata in CLI JSON envelopes", () => {
    expect(
      buildCliMappedErrorPayload({
        code: "RATE_LIMITED",
        message: "Request limit reached.",
        retryable: true,
        details: { status: 429, retryAfterSeconds: 17 },
      }),
    ).toEqual({
      error: "Request limit reached.",
      code: "RATE_LIMITED",
      retryable: true,
      details: { status: 429, retryAfterSeconds: 17 },
    });
  });

  it("leaves non-auth non-update terminal errors unchanged", () => {
    expect(
      formatMappedErrorForTerminal({
        code: "BACKEND_ERROR",
        message: "No matching version found",
        retryable: false,
        details: { graphqlCode: "UNKNOWN_ERROR" },
      }),
    ).toBe("No matching version found");
  });

  it("preserves backend hints in terminal errors", () => {
    expect(
      formatMappedErrorForTerminal({
        code: "NOT_FOUND",
        message: "Backend target message.",
        retryable: false,
        details: { hint: "Use the canonical package name." },
      }),
    ).toBe("Backend target message.\n  hint: Use the canonical package name.");
  });

  it("adds the CLI update command to MCP update errors in text and JSON", () => {
    const mapped = {
      code: "UPDATE_REQUIRED" as const,
      message: "Update required: Backend protocol changed",
      retryable: false,
      details: { reason: "Backend protocol changed" },
    };
    expect(formatMappedErrorForTerminal(mapped)).toBe(
      "Update required: Backend protocol changed\n\nUpdate with:\n  npm i -g githits@latest",
    );
    expect(buildCliMappedErrorPayload(mapped).details).toEqual({
      reason: "Backend protocol changed",
      updateCommand: "npm i -g githits@latest",
    });
    expect(
      buildCliMappedErrorPayload({
        ...mapped,
        details: { updateCommand: "pnpm add -g githits@latest" },
      }).details,
    ).toEqual({ updateCommand: "pnpm add -g githits@latest" });
  });

  it("formats UPDATE_REQUIRED with update command", () => {
    expect(
      formatMappedErrorForTerminal({
        code: "UPDATE_REQUIRED",
        message: "Update required: Backend protocol changed",
        retryable: false,
        details: { updateCommand: "npm i -g githits@latest" },
      }),
    ).toBe(
      "Update required: Backend protocol changed\n\nUpdate with:\n  npm i -g githits@latest",
    );
  });
});

it.each([
  "Repository provider rate limit exceeded; retry after the limit resets.",
  "Please retry later.",
])(
  "retains precise rate-limit timing despite backend retry prose: %s",
  (message) => {
    expect(
      formatMappedErrorForTerminal({
        code: "RATE_LIMITED",
        message,
        retryable: true,
        details: { retryAfterMs: 12501, retryAfterSeconds: 99 },
      }),
    ).toBe(
      `${message.replace(/; retry after the limit resets\.$/, ".")} Try again in 13 seconds.`,
    );
  },
);
it("does not duplicate the exact numeric retry instruction", () => {
  expect(
    formatMappedErrorForTerminal({
      code: "RATE_LIMITED",
      message: "Rate limited. Try again in 13 seconds.",
      retryable: true,
      details: { retryAfterSeconds: 12.501 },
    }),
  ).toBe("Rate limited. Try again in 13 seconds.");
});

it.each([0, 800, 1000])(
  "formats known %sms retry delay with matching immediate/singular text",
  (ms) => {
    const advice = ms === 0 ? "Try again now." : "Try again in 1 second.";
    const mapped = {
      code: "RATE_LIMITED" as const,
      message: "Provider limit reached; retry after reset.",
      retryable: true,
      details: { retryAfterMs: ms },
    };
    expect(formatMappedErrorForTerminal(mapped)).toBe(
      `${mapped.message} ${advice}`,
    );
    expect(formatMappedErrorForTerminal({ ...mapped, retryable: false })).toBe(
      mapped.message,
    );
    expect(
      formatMappedErrorForTerminal({
        ...mapped,
        message: `Rate limited. ${advice}`,
      }),
    ).toBe(`Rate limited. ${advice}`);
  },
);

it("uses the same compact provider sentence in CLI output", () => {
  expect(
    formatMappedErrorForTerminal({
      code: "RATE_LIMITED",
      message:
        "Repository provider rate limit exceeded; retry after the limit resets.",
      retryable: true,
      details: { rateLimitScope: "repository_provider", retryAfterMs: 12501 },
    }),
  ).toBe("Repository provider rate limit exceeded. Try again in 13 seconds.");
});

it("separates timing from an unpunctuated sibling error", () => {
  expect(
    formatMappedErrorForTerminal({
      code: "RATE_LIMITED",
      retryable: true,
      message: "Repository provider rate limit exceeded, Source unavailable",
      details: { retryAfterMs: 1501 },
    }),
  ).toBe(
    "Repository provider rate limit exceeded, Source unavailable. Try again in 2 seconds.",
  );
});

it("keeps the original backend hint on a GraphQL 503", () => {
  expect(
    formatMappedErrorForTerminal({
      code: "BACKEND_ERROR",
      message: "Search unavailable.",
      retryable: true,
      details: { status: 503, hint: "Check status." },
    }),
  ).toBe("Search unavailable.\n  hint: Check status.");
});
