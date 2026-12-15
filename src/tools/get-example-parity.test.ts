// PARITY-JSON-KEYS: CLI and MCP success payloads have the same keys.
// PARITY-ERROR-ENVELOPE: CLI and MCP errors carry the same structured metadata.
import { describe, expect, it, mock, spyOn } from "bun:test";
import {
  ApiRateLimitError,
  AuthenticationError,
  FetchTimeoutError,
  type GitHitsService,
  GitHitsServiceImpl,
  MissingSignInDetailsError,
  OAuthNetworkError,
  OAuthResponseError,
  RefreshingGitHitsService,
  TokenRefreshError,
} from "@githits/core-internal";
import { exampleAction } from "../commands/example.js";
import { createMockGitHitsService } from "../services/test-helpers.js";
import {
  createParityMcpTool,
  isProcessExitSentinel,
} from "./parity-test-helpers.js";

async function cliJson(markdown: string): Promise<unknown> {
  const logSpy = spyOn(console, "log").mockImplementation(() => {});
  try {
    await exampleAction(
      "router",
      { json: true },
      {
        githitsService: createMockGitHitsService({
          search: mock(() => Promise.resolve(markdown)),
        }),
        hasValidToken: true,
        mcpUrl: "https://mcp.example.com",
      },
    );
    return JSON.parse(String(logSpy.mock.calls[0]?.[0]));
  } finally {
    logSpy.mockRestore();
  }
}

async function mcpJson(markdown: string): Promise<unknown> {
  const tool = createParityMcpTool("get_example", {
    githitsService: createMockGitHitsService({
      search: mock(() => Promise.resolve(markdown)),
    }),
  });
  const result = await tool.handler({ query: "router", format: "json" }, {});
  return JSON.parse(result.content[0]?.text ?? "");
}

async function cliJsonError(githitsService: GitHitsService): Promise<unknown> {
  const logSpy = spyOn(console, "log").mockImplementation(() => {});
  const errorSpy = spyOn(console, "error").mockImplementation(() => {});
  const exitSpy = spyOn(process, "exit").mockImplementation(() => {
    throw new Error("process.exit");
  });
  try {
    try {
      await exampleAction(
        "router",
        { json: true },
        {
          githitsService,
          hasValidToken: true,
          mcpUrl: "https://mcp.example.com",
        },
      );
    } catch (caught) {
      if (!isProcessExitSentinel(caught)) throw caught;
    }
    const raw = errorSpy.mock.calls[0]?.[0] as string | undefined;
    return raw ? JSON.parse(raw) : undefined;
  } finally {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  }
}

async function mcpJsonError(githitsService: GitHitsService): Promise<unknown> {
  const tool = createParityMcpTool("get_example", { githitsService });
  const result = await tool.handler({ query: "router", format: "json" }, {});
  expect(result.isError).toBe(true);
  return JSON.parse(result.content[0]?.text ?? "");
}

describe("get_example parity", () => {
  it("PARITY-JSON-KEYS: CLI === MCP", async () => {
    const markdown =
      "# Example\n\n```ts\nrouter();\n```\n\nSolution ID: sol_123";

    expect(await cliJson(markdown)).toEqual(await mcpJson(markdown));
  });

  it("PARITY-ERROR-ENVELOPE: RATE_LIMITED CLI === MCP", async () => {
    const service = createMockGitHitsService({
      search: mock(() =>
        Promise.reject(new ApiRateLimitError("Request limit reached.", 17)),
      ),
    });
    const cli = await cliJsonError(service);
    const mcp = await mcpJsonError(service);

    expect(cli).toEqual(mcp);
    expect(cli).toEqual({
      error: "Request limit reached.",
      code: "RATE_LIMITED",
      retryable: true,
      details: { status: 429, retryAfterSeconds: 17 },
    });
  });

  it("preserves timeout metadata with surface-specific recovery guidance", async () => {
    const fetchFn = mock(async () => {
      throw new FetchTimeoutError(1_234);
    });
    const service = new GitHitsServiceImpl(
      "https://api.githits.com",
      "fixture-token",
      fetchFn as unknown as typeof fetch,
      1_234,
    );
    const cli = await cliJsonError(service);
    const mcp = await mcpJsonError(service);

    expect(mcp).toEqual({
      error:
        "Failed to get example: The request timed out. A result may already have been saved. Do not resubmit automatically. Ask the user to check Agent sessions at https://app.githits.com/; the example can take 5-10 minutes to appear.",
      code: "TIMEOUT",
      retryable: false,
      details: { timeoutMs: 1_234 },
    });
    expect(cli).toEqual({
      error:
        "Failed to get example: The request timed out. A result may already have been saved. Open Agent sessions at https://app.githits.com/ and allow 5-10 minutes for the example to appear before running again.",
      code: "TIMEOUT",
      retryable: false,
      details: { timeoutMs: 1_234 },
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("reports a sign-in connection failure before submitting an example", async () => {
    const service = createMockGitHitsService({
      search: mock(async () => {
        throw new OAuthNetworkError();
      }),
    });
    const expected = {
      error: "Could not reach the GitHits sign-in service.",
      code: "NETWORK",
      retryable: true,
    };
    expect(await cliJsonError(service)).toEqual(expected);
    expect(await mcpJsonError(service)).toEqual(expected);
  });

  it("preserves the recovery action when refresh after a 401 is malformed", async () => {
    const message =
      "The GitHits sign-in service returned an incomplete response.";
    const service = new RefreshingGitHitsService(
      "https://api.githits.com",
      {
        getToken: async () => "fixture-token",
        forceRefresh: async () => {
          throw new OAuthResponseError(message);
        },
      },
      () =>
        createMockGitHitsService({
          search: mock(async () => {
            throw new AuthenticationError(undefined, "server");
          }),
        }),
    );
    const expected = {
      error: message,
      code: "PROTOCOL_ERROR",
      retryable: false,
      details: {
        action: "If this keeps happening, contact support@githits.com.",
      },
    };
    expect(await cliJsonError(service)).toEqual(expected);
    expect(await mcpJsonError(service)).toEqual(expected);
    const tool = createParityMcpTool("get_example", {
      githitsService: service,
    });
    const result = await tool.handler({ query: "router" }, {});
    expect(result.content[0]?.text).toBe(
      `${message}\n\n${expected.details.action}`,
    );
  });

  it("shows how to replace missing sign-in details", async () => {
    const service = createMockGitHitsService({
      search: mock(async () => {
        throw new MissingSignInDetailsError();
      }),
    });
    const tool = createParityMcpTool("get_example", {
      githitsService: service,
    });
    const result = await tool.handler({ query: "router" }, {});
    expect(result.content[0]?.text).toEndWith(
      "\n\nSign in again:\n  githits login --force",
    );
  });

  it.each([
    ["proactive", "client deadline"],
    ["forced", "client deadline"],
    ["proactive", "HTTP 504"],
    ["forced", "HTTP 504"],
  ] as const)(
    "reports a retryable timeout for %s OAuth refresh with a %s",
    async (stage, failure) => {
      const gatewayTimeout = failure === "HTTP 504";
      const timeout = async (): Promise<never> => {
        throw gatewayTimeout
          ? new TokenRefreshError(504, '{"detail":"fixture gateway timeout"}')
          : new FetchTimeoutError(1_234);
      };
      const forceRefresh = mock(timeout);
      const search = mock(async (): Promise<never> => {
        throw new AuthenticationError(undefined, "server");
      });
      const service = new RefreshingGitHitsService(
        "https://api.githits.com",
        {
          getToken:
            stage === "proactive" ? timeout : async () => "fixture-token",
          forceRefresh,
        },
        () => createMockGitHitsService({ search }),
      );
      const expected = {
        error: "The GitHits sign-in service did not respond in time.",
        code: "TIMEOUT",
        retryable: true,
        ...(gatewayTimeout ? {} : { details: { timeoutMs: 1_234 } }),
      };

      expect(await cliJsonError(service)).toEqual(expected);
      expect(await mcpJsonError(service)).toEqual(expected);
      // The forced path sees a bearer rejection once per surface and never
      // sends an example request with refreshed credentials.
      expect(search).toHaveBeenCalledTimes(stage === "proactive" ? 0 : 2);
      expect(forceRefresh).toHaveBeenCalledTimes(stage === "proactive" ? 0 : 2);
    },
  );
});
