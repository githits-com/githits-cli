import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import {
  AGENTIC_ASK_DAILY_LIMIT_MESSAGE,
  AgenticAskHttpError,
  AgenticAskRequestTimeoutError,
  type AgenticAskResponse,
  type AgenticAskService,
} from "@githits/core-internal";
import { TermsAcceptanceRequiredError } from "@githits/core-internal/browser";
import {
  AuthRequiredError,
  type MappedError,
  RESEARCH_VERIFIED_ANSWER_GUIDANCE,
} from "@githits/mcp/internal";
import { Command } from "commander";
import displayContract from "../../packages/core-internal/src/services/fixtures/ask-display-contract.json";
import { buildMcpQuickStart } from "../../packages/mcp/src/mcp/instructions.js";
import {
  formatResearchMcpText,
  DESCRIPTION as MCP_RESEARCH_DESCRIPTION,
} from "../../packages/mcp/src/tools/research.js";
import {
  buildResearchDiscoveryExample,
  formatAgenticAskHumanResponse,
  type ResearchCommandDependencies,
  registerResearchCommand,
  researchAction,
  resolveResearchCommandPositionals,
  validateResearchCommandBeforeAction,
} from "./research.js";
import { ResearchInterrupt } from "./research-interrupt.js";

const TOOL_CALL_ID = "018f47a6-7b32-7a1e-8f45-6a2d39c81720";
const THREAD_ID = "018f47a6-7b32-7b1e-8f45-6a2d39c81720";

function result(
  overrides: Partial<AgenticAskResponse> = {},
): AgenticAskResponse {
  return { ...displayContract.cli, ...overrides };
}

function urlResult(): AgenticAskResponse {
  return displayContract.url;
}

type CliAsk = (
  request: ({ target?: string; threadId?: never } | { threadId: string }) & {
    question: string;
    sourceFormat?: "cli" | "url";
  },
  options?: { signal?: AbortSignal },
) => Promise<AgenticAskResponse>;

function clarification(): AgenticAskResponse {
  return structuredClone(displayContract.clarification);
}

describe("Ask target clarification", () => {
  it("renders provider grouping and confidence consistently in CLI and MCP", () => {
    const result = clarification();
    const text = formatAgenticAskHumanResponse(result);
    expect(text).toBe(formatResearchMcpText(result));
    expect(text).toContain("Did you mean any of these?");
    expect(text).toContain("github:openai/codex [medium]");
    expect(text).toContain("Related targets:");
    expect(text).toContain("npm:@openai/codex");
    expect(text).toContain("protected exact-name match");
    expect(text).toContain("122k stars");
    expect(text).not.toContain("Thread ID:");
    expect(text).not.toContain("githits search");
  });

  it("shows candidates even when the resolver supplies no best reference", () => {
    const result = clarification();
    result.display_markdown += "description\u001b[2J";
    const text = formatAgenticAskHumanResponse(result);
    expect(text).toContain("github:openai/codex");
    expect(text).not.toContain("\u001b");
  });

  it("writes a successful JSON clarification without retrying or exiting", async () => {
    const log = spyOn(console, "log").mockImplementation(() => undefined);
    const exit = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const ask = mock(() => Promise.resolve(clarification()));
    await researchAction(
      undefined,
      "How does codex handle chat compaction?",
      { json: true },
      createDeps(ask),
    );
    expect(ask).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      display_markdown: clarification().display_markdown,
    });
    expect(exit).not.toHaveBeenCalled();
  });
});

function createDeps(
  ask: CliAsk = mock(() => Promise.resolve(result())),
  overrides: Partial<ResearchCommandDependencies> = {},
): ResearchCommandDependencies {
  return {
    agenticAskService: {
      ask: ask as unknown as AgenticAskService["ask"],
    },
    hasValidToken: true,
    mcpUrl: "https://mcp.githits.com",
    ...overrides,
  };
}

afterEach(() => {
  mock.restore();
});

describe("Research discovery example", () => {
  const daily: MappedError = {
    code: "RATE_LIMITED",
    message: AGENTIC_ASK_DAILY_LIMIT_MESSAGE,
    retryable: false,
    details: { rateLimitScope: "daily" },
  };

  it.each([
    "npm:example",
    "github:acme/lib@v1",
    "https://github.com/acme/lib",
    "site:example.com/docs",
    " npm:example ",
  ])("preserves a search-compatible explicit target: %s", (target) => {
    expect(buildResearchDiscoveryExample(daily, target)).toBe(
      `githits search --in '${target}' -- 'your query'`,
    );
  });

  it.each([undefined, "", " ", "express", "npm:", "lib/router.js"])(
    "omits recovery without a search-compatible target: %s",
    (target) => {
      expect(buildResearchDiscoveryExample(daily, target)).toBeUndefined();
    },
  );

  it.each([
    { ...daily, details: { rateLimitScope: "request" as const } },
    { ...daily, details: undefined },
    { ...daily, code: "NETWORK" as const },
  ])("omits recovery for other failures: %j", (failure) => {
    expect(
      buildResearchDiscoveryExample(failure, "npm:example"),
    ).toBeUndefined();
  });

  it("quotes the original target with a fixed query", () => {
    const example = buildResearchDiscoveryExample(
      daily,
      "github:acme/lib@feat/o'reilly-λ",
    );
    expect(example).toBe(
      "githits search --in 'github:acme/lib@feat/o'\"'\"'reilly-λ' -- 'your query'",
    );
  });

  it("escapes whitespace in the original target", () => {
    const example = buildResearchDiscoveryExample(daily, "\tnpm:example\n");
    expect(example).toBe(
      "githits search --in $'\\x09npm:example\\x0a' -- 'your query'",
    );
  });
});

describe("researchAction", () => {
  it("forwards target and question and prints readable source commands", async () => {
    const ask = mock(() => Promise.resolve(result()));
    const write = spyOn(process.stdout, "write").mockImplementation(() => true);

    await researchAction(
      "npm:example",
      "How is the client created?",
      {},
      createDeps(ask),
    );

    expect(ask).toHaveBeenCalledWith(
      {
        target: "npm:example",
        question: "How is the client created?",
      },
      undefined,
    );
    expect(write.mock.calls[0]?.[0]).toBe(displayContract.cli.display_markdown);
  });

  it("continues a thread without a target", async () => {
    const ask = mock(() => Promise.resolve(result()));
    spyOn(process.stdout, "write").mockImplementation(() => true);

    await researchAction(
      undefined,
      "Where is that choice checked?",
      { thread: THREAD_ID },
      createDeps(ask),
    );

    expect(ask).toHaveBeenCalledWith(
      {
        threadId: THREAD_ID,
        question: "Where is that choice checked?",
      },
      undefined,
    );
  });

  it.each([undefined, "url"] as const)(
    "forwards a question without target or thread with source format %s",
    async (sourceFormat) => {
      const ask = mock(() =>
        Promise.resolve(sourceFormat === "url" ? urlResult() : result()),
      );
      spyOn(console, "log").mockImplementation(() => undefined);
      await researchAction(
        undefined,
        "How does Express routing work?",
        { json: true, sourceFormat },
        createDeps(ask),
      );
      expect(ask).toHaveBeenCalledWith(
        {
          question: "How does Express routing work?",
          ...(sourceFormat ? { sourceFormat } : {}),
        },
        undefined,
      );
    },
  );

  it("rejects ambiguous and malformed thread selectors", async () => {
    const ask = mock(() => Promise.resolve(result()));

    await expect(
      researchAction(
        "npm:example",
        "How?",
        { thread: THREAD_ID },
        createDeps(ask),
      ),
    ).rejects.toThrow("Do not provide a target");
    await expect(
      researchAction(
        undefined,
        "How?",
        { thread: "not-a-uuid" },
        createDeps(ask),
      ),
    ).rejects.toThrow("thread UUID");
    expect(ask).not.toHaveBeenCalled();
  });

  it("rejects a legacy repository target before authentication or service work", async () => {
    const ask = mock(() => Promise.resolve(result()));

    await expect(
      researchAction(
        "github:expressjs/express#main",
        "How?",
        {},
        createDeps(ask, { hasValidToken: false }),
      ),
    ).rejects.toThrow(
      'Use "github:expressjs/express@main"; # is reserved for semantic fragments.',
    );
    expect(ask).not.toHaveBeenCalled();
  });

  it.each([
    "https://expressjs.com/en/guide/",
    "https://github.com/facebook/react/tree/main#readme",
  ])(
    "leaves non-repository URL target %s for backend classification",
    async (target) => {
      const ask = mock(() => Promise.resolve(result()));
      spyOn(process.stdout, "write").mockImplementation(() => true);

      await researchAction(target, "How?", {}, createDeps(ask));

      expect(ask).toHaveBeenCalledWith({ target, question: "How?" }, undefined);
    },
  );

  it("preserves the complete API response on JSON stdout", async () => {
    const response = {
      ...result(),
      usage: { input_tokens: 1 },
      future_field: true,
    };
    const log = spyOn(console, "log").mockImplementation(() => undefined);
    const write = spyOn(process.stdout, "write").mockImplementation(() => true);

    await researchAction(
      "npm:example",
      "How?",
      { json: true },
      createDeps(mock(() => Promise.resolve(response))),
    );

    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual(response);
    expect(write).not.toHaveBeenCalled();
  });

  it("requests and renders original upstream URLs when selected", async () => {
    const response = urlResult();
    const ask = mock(() => Promise.resolve(response));
    const write = spyOn(process.stdout, "write").mockImplementation(() => true);

    await researchAction(
      "npm:example",
      "How?",
      { sourceFormat: "url" },
      createDeps(ask),
    );

    expect(ask).toHaveBeenCalledWith(
      {
        target: "npm:example",
        question: "How?",
        sourceFormat: "url",
      },
      undefined,
    );
    expect(write.mock.calls[0]?.[0]).toBe(displayContract.url.display_markdown);
  });

  it("returns only the URL envelope when URL sources and JSON are selected", async () => {
    const response = urlResult();
    const log = spyOn(console, "log").mockImplementation(() => undefined);

    await researchAction(
      "npm:example",
      "How?",
      { json: true, sourceFormat: "url" },
      createDeps(mock(() => Promise.resolve(response))),
    );

    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual(response);
    expect(log.mock.calls[0]?.[0]).not.toContain("usage");
  });

  it("stops interactive progress before writing the answer", async () => {
    const events: string[] = [];
    const write = spyOn(process.stdout, "write").mockImplementation(() => {
      events.push("answer");
      return true;
    });

    await researchAction(
      "npm:example",
      "How?",
      {},
      createDeps(undefined, {
        createSpinner: () => ({ stop: () => events.push("spinner stopped") }),
      }),
    );

    expect(events).toEqual(["spinner stopped", "answer"]);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("throws the standard auth error before invoking the service", async () => {
    const ask = mock(() => Promise.resolve(result()));
    await expect(
      researchAction(
        "npm:example",
        "How?",
        {},
        createDeps(ask, { hasValidToken: false }),
      ),
    ).rejects.toBeInstanceOf(AuthRequiredError);
    expect(ask).not.toHaveBeenCalled();
  });

  it("prints standard JSON auth guidance when no token is available", async () => {
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    const exit = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      researchAction(
        "npm:example",
        "How?",
        { json: true },
        createDeps(undefined, { hasValidToken: false }),
      ),
    ).rejects.toThrow("process.exit");

    expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toEqual({
      error: "No local GitHits authentication token found.",
      code: "AUTH_REQUIRED",
      retryable: false,
      details: { authSource: "local" },
    });
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("prints retry guidance and the failure run ID", async () => {
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const failure = new AgenticAskHttpError(
      "RATE_LIMITED",
      "Research is rate limited.",
      429,
      TOOL_CALL_ID,
      12,
      true,
      THREAD_ID,
    );

    await expect(
      researchAction(
        "npm:example",
        "How?",
        {},
        createDeps(mock(() => Promise.reject(failure))),
      ),
    ).rejects.toThrow("process.exit");

    expect(error.mock.calls[0]?.[0]).toBe(
      `Research is rate limited. Try again in 12 seconds.\nResearch run ID: ${TOOL_CALL_ID}\nThread ID: ${THREAD_ID}`,
    );
  });

  it.each([false, true])(
    "daily Research recovery preserves example and diagnostics (%s)",
    async (json) => {
      const error = spyOn(console, "error").mockImplementation(() => undefined);
      const log = spyOn(console, "log").mockImplementation(() => undefined);
      const write = spyOn(process.stdout, "write").mockImplementation(
        () => true,
      );
      const exit = spyOn(process, "exit").mockImplementation(() => {
        throw new Error("process.exit");
      });
      const failure = new AgenticAskHttpError(
        "RATE_LIMITED",
        AGENTIC_ASK_DAILY_LIMIT_MESSAGE,
        429,
        TOOL_CALL_ID,
        43_200,
        false,
        THREAD_ID,
        undefined,
        "daily",
      );
      const ask = mock(() => Promise.reject(failure));

      await expect(
        researchAction("npm:example", "How?", { json }, createDeps(ask)),
      ).rejects.toThrow("process.exit");

      const example = "githits search --in 'npm:example' -- 'your query'";
      expect(exit).toHaveBeenCalledWith(1);
      expect(ask).toHaveBeenCalledTimes(1);
      expect(ask).toHaveBeenCalledWith(
        { target: "npm:example", question: "How?" },
        undefined,
      );
      expect(error).toHaveBeenCalledTimes(1);
      expect(log).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();

      if (json) {
        expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toEqual({
          error: AGENTIC_ASK_DAILY_LIMIT_MESSAGE,
          code: "RATE_LIMITED",
          retryable: false,
          details: {
            status: 429,
            retryAfterSeconds: 43_200,
            rateLimitScope: "daily",
            example,
          },
          tool_call_id: TOOL_CALL_ID,
          thread_id: THREAD_ID,
        });
      } else {
        expect(error.mock.calls[0]?.[0]).toBe(
          `${AGENTIC_ASK_DAILY_LIMIT_MESSAGE}\nExample: ${example}\nResearch run ID: ${TOOL_CALL_ID}\nThread ID: ${THREAD_ID}`,
        );
      }
      expect(error.mock.calls[0]?.[0]).not.toContain("How?");
    },
  );

  it.each([
    { target: undefined, thread: undefined },
    { target: undefined, thread: THREAD_ID },
    { target: "express", thread: undefined },
    { target: "lib/router.js", thread: undefined },
  ])("keeps daily recovery generic for %j", async ({ target, thread }) => {
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    const write = spyOn(process.stdout, "write").mockImplementation(() => true);
    spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const ask = mock(() =>
      Promise.reject(
        new AgenticAskHttpError(
          "RATE_LIMITED",
          AGENTIC_ASK_DAILY_LIMIT_MESSAGE,
          429,
          TOOL_CALL_ID,
          43_200,
          false,
          THREAD_ID,
          undefined,
          "daily",
        ),
      ),
    );
    await expect(
      researchAction(target, "How?", { thread, json: true }, createDeps(ask)),
    ).rejects.toThrow("process.exit");
    const payload = JSON.parse(String(error.mock.calls[0]?.[0]));
    expect(payload.error).toBe(AGENTIC_ASK_DAILY_LIMIT_MESSAGE);
    expect(payload.details).not.toHaveProperty("example");
    expect(payload.details).not.toHaveProperty("action");
    expect(payload.tool_call_id).toBe(TOOL_CALL_ID);
    expect(payload.thread_id).toBe(THREAD_ID);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    expect(write).not.toHaveBeenCalled();
  });

  it("renders the shared terms-acceptance remediation", async () => {
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      researchAction(
        "npm:example",
        "How?",
        {},
        createDeps(
          mock(() => Promise.reject(new TermsAcceptanceRequiredError())),
        ),
      ),
    ).rejects.toThrow("process.exit");

    expect(error.mock.calls[0]?.[0]).toBe(
      "Terms acceptance required. Run `githits settings terms accept`, then retry.",
    );
  });

  it("sanitizes mapped human error messages", async () => {
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      researchAction(
        "npm:example",
        "How?",
        {},
        createDeps(
          mock(() =>
            Promise.reject(
              new AgenticAskHttpError(
                "ACCESS_DENIED",
                "Access\u001b[31m denied.\u0007",
                403,
              ),
            ),
          ),
        ),
      ),
    ).rejects.toThrow("process.exit");

    expect(error.mock.calls[0]?.[0]).toEndWith("\n\n  githits settings terms");
    expect(error.mock.calls[0]?.[0]).toStartWith(
      "Access denied. Confirm that your project",
    );
  });

  it("sanitizes opaque error IDs and backend hints only for terminal output", async () => {
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const failure = new AgenticAskHttpError(
      "INVALID_TARGET",
      "Use an exact target. Retry\u001b[31m here.",
      400,
      "run\u001b[31m-V2",
      undefined,
      false,
      "thread\u0007-V2",
      {
        code: "future code",
        message: "Use an exact target.",
        hint: "Retry\u001b[31m here.",
      },
    );
    await expect(
      researchAction(
        "npm:example",
        "How?",
        {},
        createDeps(mock(() => Promise.reject(failure))),
      ),
    ).rejects.toThrow("process.exit");
    expect(error.mock.calls[0]?.[0]).toBe(
      "Use an exact target. Retry here.\nResearch run ID: run-V2\nThread ID: thread-V2",
    );
  });

  it("preserves structured timeout data without exposing usage", async () => {
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      researchAction(
        "npm:example",
        "How?",
        { json: true },
        createDeps(
          mock(() =>
            Promise.reject(new AgenticAskRequestTimeoutError(210_000)),
          ),
        ),
      ),
    ).rejects.toThrow("process.exit");

    expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toEqual({
      error:
        "Research timed out. The run may have completed, so it may still use credits. Running it again may use more credits.",
      code: "TIMEOUT",
      retryable: false,
      details: { timeoutMs: 210_000 },
    });
  });

  it("preserves the retry delay for a confirmed admission refusal", async () => {
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    const refusal = new AgenticAskHttpError(
      "SERVICE_UNAVAILABLE",
      "Research is temporarily unavailable.",
      503,
      undefined,
      17,
      true,
    );
    await expect(
      researchAction(
        "npm:example",
        "How?",
        {},
        createDeps(
          mock(async () => {
            throw refusal;
          }),
        ),
      ),
    ).rejects.toThrow("process.exit");
    expect(error.mock.calls[0]?.[0]).toContain("Try again in 17 seconds.");
  });

  it("omits a failure run ID when the service supplies none", async () => {
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      researchAction(
        "npm:example",
        "How?",
        { json: true },
        createDeps(
          mock(() =>
            Promise.reject(
              new AgenticAskHttpError(
                "SERVICE_UNAVAILABLE",
                "Research is temporarily unavailable.",
                503,
                undefined,
                undefined,
                true,
              ),
            ),
          ),
        ),
      ),
    ).rejects.toThrow("process.exit");

    expect(JSON.parse(String(error.mock.calls[0]?.[0]))).not.toHaveProperty(
      "tool_call_id",
    );
  });

  it("stops waiting when the service leaves a response body pending on abort", async () => {
    const controller = new AbortController();
    const reason = new Error("cancelled");
    const ask: CliAsk = () => {
      queueMicrotask(() => controller.abort(reason));
      return new Promise(() => {});
    };
    await expect(
      researchAction(
        "npm:example",
        "How?",
        {},
        createDeps(ask, { signal: controller.signal }),
      ),
    ).rejects.toBe(reason);
  });

  it("propagates caller cancellation after stopping progress output", async () => {
    const controller = new AbortController();
    const reason = new Error("cancelled");
    const ask = mock(async () => {
      controller.abort(reason);
      throw reason;
    });

    await expect(
      researchAction(
        "npm:example",
        "How?",
        {},
        createDeps(ask, { signal: controller.signal }),
      ),
    ).rejects.toBe(reason);
  });
});

describe("Research human formatting", () => {
  it.each(Object.entries(displayContract))(
    "prints backend contract case %s",
    (_name, wire) => {
      expect(formatAgenticAskHumanResponse(wire)).toBe(wire.display_markdown);
    },
  );

  it("preserves new, reordered, or removed sections and opaque metadata", async () => {
    const wire = result({
      display_markdown: "New heading\n\n```sh\nfuture_read --flag 'a b'\n```\n",
      future: { nested: true },
      tool_call_id: "opaque-v2",
    });
    expect(formatAgenticAskHumanResponse(wire)).toBe(wire.display_markdown);
    const log = spyOn(console, "log").mockImplementation(() => {});
    await researchAction(
      undefined,
      "How?",
      { json: true },
      createDeps(async () => wire),
    );
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual(wire);
  });

  it("preserves Markdown whitespace and Unicode while stripping controls", () => {
    expect(
      formatAgenticAskHumanResponse({
        display_markdown:
          "  First\n\tindented\n\t\tdeep\n\u001b[31mHéllo\u0007\n\n",
      }),
    ).toBe("  First\n\tindented\n\t\tdeep\nHéllo\n\n");
  });

  it.each([null, {}, { display_markdown: 42 }, { answer_markdown: "legacy" }])(
    "fails text clearly but preserves malformed JSON: %j",
    async (wire) => {
      expect(() => formatAgenticAskHumanResponse(wire)).toThrow(
        "invalid Research response",
      );
      const log = spyOn(console, "log").mockImplementation(() => {});
      await researchAction(
        undefined,
        "How?",
        { json: true },
        createDeps(async () => wire as unknown as AgenticAskResponse),
      );
      expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual(wire);
    },
  );

  it("does not trim or reject an empty display string in the client", () => {
    expect(formatAgenticAskHumanResponse({ display_markdown: "" })).toBe("");
  });
});

describe("Research positional parsing", () => {
  it.each(["How does Express routing work?", "express", "npm:example"])(
    "treats one positional as the question without guessing target syntax: %s",
    (question) => {
      expect(
        resolveResearchCommandPositionals(question, undefined, undefined),
      ).toEqual({
        target: undefined,
        question,
      });
    },
  );

  it.each([
    ["empty", ""],
    ["space", " "],
    ["next line", "\u0085"],
    ["byte order mark", "\ufeff"],
  ] as const)("rejects a blank explicit target: %s", (_label, target) => {
    expect(() =>
      resolveResearchCommandPositionals(target, "How?", undefined),
    ).toThrow("non-empty target");
  });

  it("keeps the initial target and question form", () => {
    expect(
      resolveResearchCommandPositionals("npm:example", "How?", undefined),
    ).toEqual({ target: "npm:example", question: "How?" });
  });

  it("treats the only positional as the question with --thread", () => {
    expect(
      resolveResearchCommandPositionals(
        "Where is that checked?",
        undefined,
        THREAD_ID,
      ),
    ).toEqual({ target: undefined, question: "Where is that checked?" });
  });

  it("rejects ambiguous and incomplete positional forms", () => {
    expect(() =>
      resolveResearchCommandPositionals("npm:example", "How?", THREAD_ID),
    ).toThrow("Do not provide a target");
    expect(() =>
      resolveResearchCommandPositionals(undefined, undefined, undefined),
    ).toThrow("Provide a question");
    expect(() =>
      resolveResearchCommandPositionals(undefined, undefined, THREAD_ID),
    ).toThrow("Provide a question");
  });
});

describe("Research registration", () => {
  it.each(
    ["research"].flatMap((command) =>
      (
        [
          ["empty", ""],
          ["space", " "],
          ["tab and newline", "\t\n"],
          ["next line", "\u0085"],
          ["byte order mark", "\ufeff"],
        ] as const
      ).flatMap(([label, question]) => [
        [`${label}, question only`, [command, question]] as const,
        [
          `${label}, explicit target`,
          [command, "npm:example", question],
        ] as const,
        [
          `${label}, thread`,
          [command, "--thread", THREAD_ID, question],
        ] as const,
      ]),
    ),
  )(
    "rejects blank questions before root command work: %s",
    async (_label, args) => {
      const program = new Command().name("githits").exitOverride();
      let rootWorkStarted = false;
      const action = mock(() => undefined);
      program.hook("preAction", (_thisCommand, actionCommand) => {
        validateResearchCommandBeforeAction(actionCommand);
        rootWorkStarted = true;
      });
      registerResearchCommand(program).action(action);
      await expect(
        program.parseAsync(["node", "githits", ...args]),
      ).rejects.toThrow("non-empty question");
      expect(rootWorkStarted).toBe(false);
      expect(action).not.toHaveBeenCalled();
    },
  );

  it.each(
    ["research"].flatMap((command) =>
      [
        [command, "How does Express routing work?"],
        [
          command,
          "--json",
          "How does Express routing work?",
          "--source-format",
          "url",
        ],
        [command, "npm:express", "How is routing implemented?"],
        [command, "--thread", THREAD_ID, "Where is that checked?"],
      ].map((args) => ({ args })),
    ),
  )("accepts valid positionals through Commander: %j", async ({ args }) => {
    const program = new Command().name("githits").exitOverride();
    const action = mock(() => undefined);
    program.hook("preAction", (_thisCommand, actionCommand) => {
      expect(actionCommand.name()).toBe("research");
      validateResearchCommandBeforeAction(actionCommand);
    });
    registerResearchCommand(program).action(action);
    await program.parseAsync(["node", "githits", ...args]);
    expect(action).toHaveBeenCalledTimes(1);
  });

  it.each(
    ["research"].flatMap((command) => [
      [
        `${command}: missing follow-up question`,
        [command, "--thread", THREAD_ID],
      ],
      [`${command}: missing initial question`, [command]],
      [
        `${command}: target combined with thread`,
        [command, "npm:example", "How?", "--thread", THREAD_ID],
      ],
      [
        `${command}: malformed thread`,
        [command, "--thread", "not-a-uuid", "How?"],
      ],
    ]),
  )("rejects %s before root command work", async (_name, args) => {
    const program = new Command().name("githits").exitOverride();
    let rootWorkStarted = false;
    program.hook("preAction", (_thisCommand, actionCommand) => {
      validateResearchCommandBeforeAction(actionCommand);
      rootWorkStarted = true;
    });
    registerResearchCommand(program);

    await expect(
      program.parseAsync(["node", "githits", ...args]),
    ).rejects.toBeInstanceOf(Error);
    expect(rootWorkStarted).toBe(false);
  });
});

describe("Research answer guidance", () => {
  it("tells CLI and MCP callers to cite verified sources directly", () => {
    const program = new Command().name("githits");
    const help = registerResearchCommand(program)
      .helpInformation()
      .replace(/\s+/g, " ");

    // Agents re-read cited sources after a complete answer; every surface
    // must describe them as citations to read only when a detail is missing.
    expect(help).toContain(RESEARCH_VERIFIED_ANSWER_GUIDANCE);
    expect(help).toContain("Source pointers: CLI read commands (default)");
    expect(MCP_RESEARCH_DESCRIPTION).toContain(
      RESEARCH_VERIFIED_ANSWER_GUIDANCE,
    );
    expect(buildMcpQuickStart().replace(/\s+/g, " ")).toContain(
      RESEARCH_VERIFIED_ANSWER_GUIDANCE,
    );
  });
});

describe("Research interrupt before the response body", () => {
  it("omits the support prompt when there are no IDs", () => {
    const { mapped } = new ResearchInterrupt(new Response(null)).failure();
    expect(mapped.message).toBe(
      "Research stopped. GitHits received your request, so it may still use credits. Running it again may use more credits.",
    );
  });

  it.each([400, 401, 403])(
    "reports an HTTP %i rejection without suggesting a paid run",
    (status) => {
      const { mapped, threadId } = new ResearchInterrupt(
        new Response(null, { status }),
      ).failure("existing");
      expect(mapped.code).toBe(
        status === 400 ? "INVALID_ARGUMENT" : "ACCESS_DENIED",
      );
      expect(mapped.message).not.toContain("Agent sessions");
      expect(mapped.message.includes("githits settings terms")).toBe(
        status === 403,
      );
      expect(threadId).toBe("existing");
    },
  );

  it.each([false, true])(
    "retains quota timing with run ID present = %s",
    (received) => {
      const headers = new Headers({ "Retry-After": "37" });
      if (received) headers.set("X-GitHits-Tool-Call-Id", "run");
      const { mapped, threadId, toolCallId, support } = new ResearchInterrupt(
        new Response(null, { status: 429, headers }),
      ).failure("existing");
      expect(mapped).toMatchObject({
        code: "RATE_LIMITED",
        retryable: false,
        details: { status: 429, retryAfterSeconds: 37 },
      });
      expect(mapped.message).toContain("Wait at least 37 seconds");
      expect(mapped.message).not.toContain("Agent sessions");
      expect(support).toBe(received);
      expect(mapped.message).not.toContain("more credits");
      expect(toolCallId).toBe(received ? "run" : undefined);
      expect(threadId).toBe("existing");
    },
  );
});
