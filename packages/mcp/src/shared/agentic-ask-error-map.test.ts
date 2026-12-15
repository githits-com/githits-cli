import { expect, it } from "bun:test";
import {
  AgenticAskHttpError,
  AgenticAskResponseTooLargeError,
  ApiRateLimitError,
  KeychainReadTimeoutError,
  MalformedAgenticAskResponseError,
  OAuthResponseError,
  OAuthTimeoutError,
} from "@githits/core-internal";
import {
  mapAgenticAskError,
  researchSupport,
} from "./agentic-ask-error-map.js";

it.each([
  { code: "TARGET_RESOLUTION_FAILED", reason: "missing_best" },
  { code: "TARGET_VERSION_UNAVAILABLE", reason: "version_not_indexed" },
])(
  "retains Ask diagnostics in the shared CLI/MCP envelope: %j",
  ({ code, reason }) => {
    const targetError = {
      code,
      message: "The Ask target lookup found no supported match.",
      hint: "Check the exact repository or registry/package identity for Ask.",
      reason,
    };
    const message = `${targetError.message} ${targetError.hint}`;
    const result = mapAgenticAskError(
      new AgenticAskHttpError(
        "INVALID_TARGET",
        message,
        400,
        "call-id",
        undefined,
        false,
        "thread-id",
        targetError,
      ),
    );
    expect(result).toEqual({
      mapped: {
        code: "INVALID_ARGUMENT",
        message,
        retryable: false,
        details: {
          status: 400,
          targetErrorCode: code,
          reason,
          hint: targetError.hint,
        },
      },
      toolCallId: "call-id",
      threadId: "thread-id",
    });
  },
);

it.each([
  "INVALID_TARGET_SYNTAX",
  "TARGET_RESOLUTION_FAILED",
  "TARGET_VERSION_UNAVAILABLE",
])("keeps %s separate from an absent resolver reason", (code) => {
  const targetError = {
    code,
    message: "Target error.",
    hint: "Check the target.",
  };
  const result = mapAgenticAskError(
    new AgenticAskHttpError(
      "INVALID_TARGET",
      "Target error. Check the target.",
      400,
      undefined,
      undefined,
      false,
      undefined,
      targetError,
    ),
  );
  expect(result.mapped.details).toEqual({
    status: 400,
    targetErrorCode: code,
    hint: targetError.hint,
  });
});

it.each([
  [
    new MalformedAgenticAskResponseError(),
    "GitHits returned an invalid Research response.",
  ],
  [
    new AgenticAskResponseTooLargeError(),
    "GitHits returned a Research response that was too large.",
  ],
] as const)(
  "maps protocol failures with Research wording",
  (error, message) => {
    const failure = mapAgenticAskError(error, "submitted");
    expect(failure.threadId).toBe("submitted");
    expect(failure.mapped).toEqual({
      code: "PROTOCOL_ERROR",
      message: `${message} The run may have completed, so it may still use credits. Running it again may use more credits.`,
      retryable: false,
    });
  },
);

it("uses Research wording for an unexpected failure", () => {
  expect(mapAgenticAskError(new Error("private failure")).mapped).toEqual({
    code: "UNKNOWN",
    message: "Research failed unexpectedly.",
    retryable: false,
  });
});

it("preserves the sign-in action after a rejected Research credential", () => {
  const message =
    "The GitHits sign-in service returned an incomplete response.";
  expect(mapAgenticAskError(new OAuthResponseError(message)).mapped).toEqual({
    code: "PROTOCOL_ERROR",
    message,
    retryable: false,
    details: {
      action: "If this keeps happening, contact support@githits.com.",
    },
  });
});

it("preserves pre-submission failures without paid run guidance", () => {
  for (const [error, code] of [
    [new OAuthTimeoutError(10), "TIMEOUT"],
    [new KeychainReadTimeoutError(), "KEYCHAIN_TIMEOUT"],
    [new ApiRateLimitError("OAuth throttled", 12), "RATE_LIMITED"],
  ] as const) {
    const { mapped } = mapAgenticAskError(error);
    expect(mapped).toMatchObject({ code, retryable: true });
    expect(mapped.message).not.toContain("may have completed");
    if (code === "RATE_LIMITED")
      expect(mapped.details?.retryAfterSeconds).toBe(12);
  }
});

it.each([
  ["EXECUTION_FAILED", 500, false, true],
  ["HTTP_ERROR", 502, false, true],
  ["TIMEOUT", 504, false, true],
  ["TIMEOUT", 504, true, false],
  ["SERVICE_UNAVAILABLE", 503, true, false],
  ["INVALID_REQUEST", 422, false, false],
] as const)(
  "limits HTTP recovery to uncertain runs (%s %d retryable=%s)",
  (code, status, retryable, uncertain) => {
    const error = new AgenticAskHttpError(
      code,
      "Failure.",
      status,
      "run",
      undefined,
      retryable,
    );
    const failure = mapAgenticAskError(error, "submitted");
    expect(failure.mapped.retryable).toBe(retryable);
    expect(
      researchSupport(failure, false).includes("support@githits.com"),
    ).toBe(uncertain);
    expect(failure.threadId).toBe(uncertain ? "submitted" : undefined);
    expect(failure.toolCallId).toBe("run");
  },
);

it("suggests checking terms and project access for denied Research", () => {
  const { mapped } = mapAgenticAskError(
    new AgenticAskHttpError(
      "ACCESS_DENIED",
      "Access to Research is denied.",
      403,
    ),
  );
  expect(mapped.code).toBe("ACCESS_DENIED");
  expect(mapped.message).toContain("githits settings terms");
  expect(mapped.message).toContain("project has Research access");
});

it.each([
  [undefined, undefined, ""],
  ["run", undefined, "tool_call_id"],
  [undefined, "thread", "thread_id"],
  ["run", "thread", "tool_call_id and thread_id"],
] as const)(
  "names only available JSON fields for %s and %s",
  (run, thread, fields) => {
    const failure = mapAgenticAskError(
      new AgenticAskHttpError(
        "TIMEOUT",
        "Research timed out.",
        504,
        run,
        undefined,
        false,
        thread,
      ),
    );
    expect(researchSupport(failure, true)).toBe(
      fields
        ? ` If you contact support@githits.com about this run, include ${fields}.`
        : "",
    );
  },
);
