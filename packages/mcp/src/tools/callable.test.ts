import { describe, expect, it, mock } from "bun:test";
import type { GitHitsService } from "@githits/core-internal";
import { z } from "zod";
import {
  ApiRateLimitError,
  AuthenticationError,
  createResearchTool,
  FetchTimeoutError,
  GitHitsRequestTimeoutError,
  TermsAcceptanceRequiredError,
} from "../tools.js";
import { toCallableTool } from "./callable.js";
import { createGetExampleTool, type GetExampleService } from "./get-example.js";
import { QUICK_START_PREREQUISITE } from "./quick-start.js";
import {
  READ_ONLY_TOOL_ANNOTATIONS,
  type ToolDefinition,
  textResult,
} from "./types.js";

describe("toCallableTool", () => {
  it("emits an input schema with defaults, descriptions, and optional fields", () => {
    const service: GetExampleService = {
      search: async () => "result",
    };
    const callable = toCallableTool(createGetExampleTool(service));
    const schema = callable.inputSchema as {
      required?: string[];
      properties?: Record<string, Record<string, unknown>>;
      additionalProperties?: boolean;
    };

    expect(schema.required).toEqual(["query"]);
    expect(schema.additionalProperties).toBeUndefined();
    expect(schema.properties?.query).toMatchObject({
      type: "string",
      minLength: 1,
      description:
        "Natural-language query describing the code example you need.",
    });
    expect(schema.properties?.language).toMatchObject({
      type: "string",
      minLength: 1,
    });
    expect(schema.properties?.format).toMatchObject({
      type: "string",
      enum: ["text", "json"],
      default: "text",
    });
    expect(callable.description).not.toContain(QUICK_START_PREREQUISITE);
  });

  it("validates before calling the service and strips unknown input", async () => {
    const search = mock(() => Promise.resolve("result"));
    const service: GetExampleService = { search };
    const callable = toCallableTool(createGetExampleTool(service));

    await expect(callable.execute({ language: "typescript" })).rejects.toThrow(
      "Invalid input",
    );
    expect(search).not.toHaveBeenCalled();

    await callable.execute({ query: "hello", unknown: "ignored" });
    expect(search).toHaveBeenCalledWith({
      query: "hello",
      sourceFormat: "mcp",
      language: undefined,
      licenseMode: undefined,
      includeExplanation: false,
    });
  });

  it("rejects internal renderer names before making a service call", async () => {
    const search = mock(async () => "result");
    const callable = toCallableTool(createGetExampleTool({ search }));
    await expect(
      callable.execute({ query: "router", format: "text-v1" }),
    ).rejects.toThrow("Invalid option");
    expect(search).not.toHaveBeenCalled();
  });

  it("applies schema defaults before invoking a handler", async () => {
    const handler = mock(async (args: { format: "text" | "json" }) =>
      textResult(args.format),
    );
    const schema = {
      format: z.enum(["text", "json"]).default("text"),
    };
    const definition: ToolDefinition<
      { format: "text" | "json" },
      typeof schema
    > = {
      name: "default-test",
      description: "default test",
      schema,
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
      handler,
    };
    const callable = toCallableTool(definition);

    await expect(callable.execute({})).resolves.toEqual({
      content: [{ type: "text", text: "text" }],
    });
    expect(handler).toHaveBeenCalledWith(
      { format: "text" },
      { authAction: "Authenticate with GitHits, then retry." },
    );
  });

  it("maps public service errors with host-neutral callable remediation", async () => {
    const errorCases = [
      {
        error: new AuthenticationError(),
        payload: {
          error: "Authentication required.",
          code: "AUTH_REQUIRED",
          retryable: false,
          details: {
            authSource: "local",
            action: "Authenticate with GitHits, then retry.",
          },
        },
      },
      {
        error: new ApiRateLimitError("Request rate limited.", 17),
        payload: {
          error: "Request rate limited.",
          code: "RATE_LIMITED",
          retryable: true,
          details: { status: 429, retryAfterSeconds: 17 },
        },
      },
      {
        error: new GitHitsRequestTimeoutError(
          2_500,
          undefined,
          "https://app.githits.com/",
        ),
        payload: {
          error:
            "Failed to get example: The request timed out. A result may already have been saved. Do not resubmit automatically. Ask the user to check Agent sessions at https://app.githits.com/; the example can take 5-10 minutes to appear.",
          code: "TIMEOUT",
          retryable: false,
          details: { timeoutMs: 2_500 },
        },
      },
      {
        error: new TermsAcceptanceRequiredError(),
        payload: {
          error:
            "Terms acceptance required. Review and accept the current terms at https://app.githits.com/settings/privacy, then retry.",
          code: "TERMS_ACCEPTANCE_REQUIRED",
          retryable: false,
          details: {
            action: "https://app.githits.com/settings/privacy",
            termsUrl: "https://githits.com/legal/terms-of-service/",
            acceptanceUrl: "https://app.githits.com/settings/privacy",
          },
        },
      },
    ] as const;

    for (const { error, payload } of errorCases) {
      const service: GetExampleService = {
        search: async () => {
          throw error;
        },
      };
      const result = await toCallableTool(
        createGetExampleTool(service),
      ).execute({ query: "hello", format: "json" });

      expect(result).toEqual({
        content: [{ type: "text", text: JSON.stringify(payload) }],
        isError: true,
      });
    }

    const authPayload = errorCases[0]?.payload;
    expect(JSON.stringify(authPayload)).not.toContain("githits login");
    expect(JSON.stringify(authPayload)).not.toContain("GITHITS_API_TOKEN");
    const termsPayload = errorCases[3]?.payload;
    expect(JSON.stringify(termsPayload)).not.toContain("settings terms accept");
  });

  it("keeps success and structured error results parity with direct tools", async () => {
    const successService: GetExampleService = {
      search: async () => "# Result",
    };
    const directSuccess = await createGetExampleTool(successService).handler({
      query: "hello",
    });
    const callableSuccess = await toCallableTool(
      createGetExampleTool(successService),
    ).execute({ query: "hello" });
    expect(callableSuccess).toEqual(directSuccess);

    const errorService: GetExampleService = {
      search: async () => {
        throw new Error("Network error");
      },
    };
    const directError = await createGetExampleTool(errorService).handler({
      query: "hello",
    });
    const callableError = await toCallableTool(
      createGetExampleTool(errorService),
    ).execute({ query: "hello" });
    expect(callableError).toEqual(directError);
  });

  it("forwards the signal and preserves cancellation rejection", async () => {
    const controller = new AbortController();
    const reason = new Error("caller cancelled");
    const search = mock(
      async (_params: unknown, options?: { signal?: AbortSignal }) => {
        expect(options?.signal).toBe(controller.signal);
        controller.abort(reason);
        throw reason;
      },
    );
    const service: GetExampleService = { search };
    const callable = toCallableTool(createGetExampleTool(service));

    await expect(
      callable.execute({ query: "hello" }, { signal: controller.signal }),
    ).rejects.toBe(reason);
  });

  it("accepts the existing GitHitsService structurally", () => {
    const existingService = {} as GitHitsService;
    const acceptsGetExampleService = (
      service: GetExampleService,
    ): GetExampleService => service;

    expect(acceptsGetExampleService(existingService)).toBe(existingService);
  });
});

it("never resubmits after an injected example deadline without a known app URL", async () => {
  const tool = toCallableTool(
    createGetExampleTool({
      search: async () => {
        throw new FetchTimeoutError(1000);
      },
    }),
  );
  const result = await tool.execute({ query: "test", format: "json" });
  expect(JSON.parse(result.content[0]?.text ?? "{}")).toMatchObject({
    code: "TIMEOUT",
    retryable: false,
    error: expect.stringContaining("may already have been saved"),
    details: { timeoutMs: 1000 },
  });
});

it("treats a deadline from an injected Research service as possibly completed", async () => {
  const tool = toCallableTool(
    createResearchTool({
      ask: async () => {
        throw new FetchTimeoutError(1000);
      },
    }),
  );
  const result = await tool.execute({ question: "How?", format: "json" });
  expect(JSON.parse(result.content[0]?.text ?? "{}")).toMatchObject({
    code: "TIMEOUT",
    retryable: false,
    error: expect.stringContaining("may have completed"),
    details: { timeoutMs: 1000 },
  });
});
