import { describe, expect, it, mock, spyOn } from "bun:test";
import { ApiRateLimitError, AuthenticationError } from "@githits/core-internal";
import {
  ExampleRequestError,
  GitHitsRequestTimeoutError,
} from "@githits/core-internal/browser";
import { AuthRequiredError } from "@githits/mcp/internal";
import { Command } from "commander";
import { createMockGitHitsService } from "../services/test-helpers.js";
import {
  type ExampleDependencies,
  exampleAction,
  registerExampleCommand,
  validateExampleCommandBeforeAction,
} from "./example.js";

describe("Example registration", () => {
  it.each([
    ["empty query", [""], "query"],
    ["byte order mark query", ["\ufeff"], "query"],
    ["next line language", ["why", "--lang", "\u0085"], "--lang"],
    ["space language", ["why", "-l", " "], "--lang"],
  ] as const)(
    "rejects blank arguments before the action: %s",
    async (_label, args, field) => {
      const program = new Command().exitOverride();
      program.hook("preAction", (_, command) =>
        validateExampleCommandBeforeAction(command),
      );
      registerExampleCommand(program);
      const action = mock(() => undefined);
      program.commands[0]!.action(action);
      await expect(
        program.parseAsync(["example", ...args], { from: "user" }),
      ).rejects.toThrow(field);
      expect(action).not.toHaveBeenCalled();
    },
  );
});

describe("exampleAction", () => {
  const mcpUrl = "https://mcp.githits.com";

  it.each([false, true])(
    "sanitizes terminal controls only outside JSON (json=%s)",
    async (json) => {
      const markdown = "# Café\r\n\t\u001b[31mexample\u001b[0m\n\u0000\u0085";
      const search = mock(() => Promise.resolve(markdown));
      const log = spyOn(console, "log").mockImplementation(() => {});
      try {
        await exampleAction(
          "example",
          { json },
          createDeps({
            githitsService: createMockGitHitsService({ search }),
          }),
        );
        const output = String(log.mock.calls[0]?.[0]);
        expect(json ? JSON.parse(output).result : output).toBe(
          json ? markdown : "# Café\n\texample\n",
        );
        expect(search).toHaveBeenCalledWith(
          expect.objectContaining({ sourceFormat: "cli" }),
        );
      } finally {
        log.mockRestore();
      }
    },
  );

  function createDeps(
    overrides: Partial<ExampleDependencies> = {},
  ): ExampleDependencies {
    return {
      githitsService: createMockGitHitsService(),
      hasValidToken: true,
      mcpUrl,
      ...overrides,
    };
  }

  it("calls service with query, language, and license mode", async () => {
    const searchFn = mock(() => Promise.resolve("result"));
    const deps = createDeps({
      githitsService: createMockGitHitsService({ search: searchFn }),
    });
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});

    await exampleAction(
      "hello world",
      { lang: "python", license: "yolo" },
      deps,
    );

    expect(searchFn).toHaveBeenCalledWith({
      query: "hello world",
      language: "python",
      licenseMode: "yolo",
      includeExplanation: undefined,
      sourceFormat: "cli",
    });
    consoleSpy.mockRestore();
  });

  it("calls service without language when --lang is omitted", async () => {
    const searchFn = mock(() => Promise.resolve("result"));
    const deps = createDeps({
      githitsService: createMockGitHitsService({ search: searchFn }),
    });
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});

    await exampleAction("hello world", {}, deps);

    expect(searchFn).toHaveBeenCalledWith({
      query: "hello world",
      language: undefined,
      licenseMode: undefined,
      includeExplanation: undefined,
      sourceFormat: "cli",
    });
    consoleSpy.mockRestore();
  });

  it("outputs JSON when --json flag provided", async () => {
    const consoleSpy = spyOn(console, "log").mockImplementation(() => {});

    await exampleAction(
      "test",
      { lang: "javascript", json: true },
      createDeps(),
    );

    const output = consoleSpy.mock.calls[0]?.[0] as string;
    const parsed = JSON.parse(output);
    expect(parsed.result).toContain("# Example");
    consoleSpy.mockRestore();
  });

  it("throws AuthRequiredError on auth failure", async () => {
    await expect(
      exampleAction(
        "test",
        { lang: "python" },
        createDeps({ hasValidToken: false }),
      ),
    ).rejects.toThrow(AuthRequiredError);
  });

  it("prints JSON auth error for --json when auth is missing", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      exampleAction(
        "test",
        { json: true },
        createDeps({ hasValidToken: false }),
      ),
    ).rejects.toThrow("process.exit");

    const output = errorSpy.mock.calls[0]?.[0] as string;
    expect(JSON.parse(output)).toEqual({
      error: "No local GitHits authentication token found.",
      code: "AUTH_REQUIRED",
      retryable: false,
      details: { authSource: "local" },
    });
    expect(exitSpy).toHaveBeenCalledWith(1);

    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("preserves CLI auth remediation when service auth fails", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const deps = createDeps({
      githitsService: createMockGitHitsService({
        search: mock(() => Promise.reject(new AuthenticationError())),
      }),
    });

    await expect(exampleAction("test", {}, deps)).rejects.toThrow(
      "process.exit",
    );

    expect(errorSpy.mock.calls[0]?.[0]).toBe(
      "Authentication required. Run `githits login` to authenticate or set GITHITS_API_TOKEN.",
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("preserves CLI auth remediation in JSON when service auth fails", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const deps = createDeps({
      githitsService: createMockGitHitsService({
        search: mock(() => Promise.reject(new AuthenticationError())),
      }),
    });

    await expect(exampleAction("test", { json: true }, deps)).rejects.toThrow(
      "process.exit",
    );

    expect(JSON.parse(errorSpy.mock.calls[0]?.[0] as string)).toEqual({
      error: "Authentication required.",
      code: "AUTH_REQUIRED",
      retryable: false,
      details: { authSource: "local" },
    });
    expect(exitSpy).toHaveBeenCalledWith(1);
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("prints uncertain timeout metadata in JSON", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const deps = createDeps({
      githitsService: createMockGitHitsService({
        search: mock(() =>
          Promise.reject(
            new GitHitsRequestTimeoutError(
              1_234,
              undefined,
              "https://app.githits.com/",
            ),
          ),
        ),
      }),
    });

    await expect(exampleAction("test", { json: true }, deps)).rejects.toThrow(
      "process.exit",
    );

    expect(JSON.parse(errorSpy.mock.calls[0]?.[0] as string)).toEqual({
      error:
        "Failed to get example: The request timed out. A result may already have been saved. Open Agent sessions at https://app.githits.com/ and allow 5-10 minutes for the example to appear before running again.",
      code: "TIMEOUT",
      retryable: false,
      details: { timeoutMs: 1_234 },
    });
    expect(exitSpy).toHaveBeenCalledWith(1);
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it.each(["NETWORK", "BACKEND_ERROR"] as const)(
    "wraps %s recovery on narrow terminals",
    async (code) => {
      const original = Object.getOwnPropertyDescriptor(
        process.stderr,
        "columns",
      );
      const errors = spyOn(console, "error").mockImplementation(() => {});
      const exit = spyOn(process, "exit").mockImplementation(() => {
        throw new Error("exit");
      });
      try {
        Object.defineProperty(process.stderr, "columns", {
          value: 48,
          configurable: true,
        });
        const deps = createDeps({
          githitsService: createMockGitHitsService({
            search: mock(async () => {
              throw new ExampleRequestError(
                code,
                "Failed.",
                "https://app.githits.com/",
              );
            }),
          }),
        });
        await expect(exampleAction("test", {}, deps)).rejects.toThrow("exit");
        const text = String(errors.mock.calls[0]?.[0]);
        expect(text.replace(/\s+/g, " ")).toContain(
          "may already have been saved",
        );
        expect(text.split("\n").every((line) => line.length <= 48)).toBe(true);
      } finally {
        if (original)
          Object.defineProperty(process.stderr, "columns", original);
        else Reflect.deleteProperty(process.stderr, "columns");
        errors.mockRestore();
        exit.mockRestore();
      }
    },
  );
  it("prints Agent sessions timeout guidance in terminal output", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const deps = createDeps({
      githitsService: createMockGitHitsService({
        search: mock(() =>
          Promise.reject(
            new GitHitsRequestTimeoutError(
              1_234,
              undefined,
              "https://app.githits.com/",
            ),
          ),
        ),
      }),
    });

    await expect(exampleAction("test", {}, deps)).rejects.toThrow(
      "process.exit",
    );

    expect(String(errorSpy.mock.calls[0]?.[0]).replace(/\s+/g, " ")).toBe(
      "Failed to get example: The request timed out. A result may already have been saved. Open Agent sessions at https://app.githits.com/ and allow 5-10 minutes for the example to appear before running again.",
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("prints retryable rate-limit metadata in JSON without retrying", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const search = mock(() =>
      Promise.reject(new ApiRateLimitError("Request limit reached.", 17)),
    );
    const deps = createDeps({
      githitsService: createMockGitHitsService({ search }),
    });

    await expect(exampleAction("test", { json: true }, deps)).rejects.toThrow(
      "process.exit",
    );

    expect(JSON.parse(errorSpy.mock.calls[0]?.[0] as string)).toEqual({
      error: "Request limit reached.",
      code: "RATE_LIMITED",
      retryable: true,
      details: { status: 429, retryAfterSeconds: 17 },
    });
    expect(search).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(1);
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("prints unresolved-language 400 candidates from the backend", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const detail =
      "Request failed with status 400. Language 'pythn' could not be resolved. Retry with one of these names: python (Python). If none match, omit language.";
    const deps = createDeps({
      githitsService: createMockGitHitsService({
        search: mock(() => Promise.reject(new Error(detail))),
      }),
    });

    await expect(
      exampleAction("test", { lang: "pythn" }, deps),
    ).rejects.toThrow("process.exit");

    expect(errorSpy.mock.calls[0]?.[0]).toBe(
      `Failed to get example: ${detail}`,
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("prints provider-neutral rate-limit guidance in terminal output", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const deps = createDeps({
      githitsService: createMockGitHitsService({
        search: mock(() =>
          Promise.reject(new ApiRateLimitError("Request limit reached.", 17)),
        ),
      }),
    });

    await expect(exampleAction("test", {}, deps)).rejects.toThrow(
      "process.exit",
    );

    expect(errorSpy.mock.calls[0]?.[0]).toBe(
      "Request limit reached. Try again in 17 seconds.",
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });
  for (const [name, serviceMessage] of [
    ["sanitized 500", "Server error (500). Try again shortly."],
    [
      "offline",
      "Could not connect to GitHits. Check your connection and GITHITS_API_URL, then try again.",
    ],
  ] as const) {
    it(`renders ${name} service errors on stderr`, async () => {
      const errorSpy = spyOn(console, "error").mockImplementation(() => {});
      const exitSpy = spyOn(process, "exit").mockImplementation(() => {
        throw new Error("process.exit");
      });
      const deps = createDeps({
        githitsService: createMockGitHitsService({
          search: mock(() => Promise.reject(new Error(serviceMessage))),
        }),
      });

      await expect(exampleAction("test", {}, deps)).rejects.toThrow(
        "process.exit",
      );

      expect(errorSpy.mock.calls[0]?.[0]).toBe(
        `Failed to get example: ${serviceMessage}`,
      );
      expect(String(errorSpy.mock.calls[0]?.[0])).not.toContain("doctype");
      expect(exitSpy).toHaveBeenCalledWith(1);
      errorSpy.mockRestore();
      exitSpy.mockRestore();
    });
  }

  it("drives the spinner from backend progress and attaches it to the search", async () => {
    const events: string[] = [];
    let notify: ((message: string) => void) | undefined;
    const search = mock(
      async (_params: unknown, options?: { progress?: unknown }) => {
        events.push(options?.progress ? "search with progress" : "search");
        notify?.("Selecting relevant sources.");
        return "result";
      },
    );
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await exampleAction(
        "example",
        {},
        createDeps({
          githitsService: createMockGitHitsService({ search }),
          createSpinner: () => ({
            active: true,
            stop: () => events.push("spinner stopped"),
            update: (label) => events.push(`label ${label}`),
          }),
          progress: {
            begin: async (onUpdate) => {
              notify = (message) => onUpdate({ progress: 3, message });
              return {
                headers: {
                  "X-GitHits-Progress-Id": "op",
                  "X-GitHits-Relay-Id": "relay",
                },
                rejected: () => {},
                end: () => events.push("progress ended"),
              };
            },
          },
        }),
      );
      expect(events).toEqual([
        "search with progress",
        "label Selecting relevant sources...",
        "progress ended",
        "spinner stopped",
      ]);
    } finally {
      log.mockRestore();
    }
  });
});
