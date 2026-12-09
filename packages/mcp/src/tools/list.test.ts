import { describe, expect, it, mock } from "bun:test";
import type {
  ListParams,
  ListResult,
  ListService,
  ListSiteWaitOutcome,
} from "@githits/core-internal";
import { ListGraphQLError } from "@githits/core-internal";
import { z } from "zod";
import { projectListResult } from "../shared/list-response.js";
import { formatListText } from "../shared/list-text.js";
import { createListTool } from "./list.js";

const FIRST_SENTENCE =
  "List files and documentation paths in a known package, repository, or site.";

function listResult(overrides: Partial<ListResult> = {}): ListResult {
  return {
    inventoryKind: "SOURCE",
    requestedTarget: "npm:express@5.2.1",
    canonicalTarget: "npm:express@5.2.1",
    entries: [],
    hasMore: false,
    nextCursor: null,
    indexedVersion: null,
    codeIndexState: null,
    indexingStatus: null,
    indexingRef: null,
    inventoryState: null,
    crawlStatus: null,
    coverageState: null,
    coverageReason: null,
    preparation: null,
    ...overrides,
  };
}

function createService(
  list: (params: ListParams) => Promise<ListResult>,
): ListService {
  return { list: mock(list) };
}

function errorPayload(result: { content: Array<{ text: string }> }) {
  return JSON.parse(result.content[0]?.text ?? "{}");
}

describe("createListTool", () => {
  it("uses the MCP argument name for a source filter on a site", async () => {
    const service = createService(async () => listResult());
    const result = await createListTool(service).handler(
      {
        target: "site:example.test",
        file_types: ["source"],
        format: "json",
      },
      {},
    );
    expect(result.isError).toBe(true);
    expect(errorPayload(result)).toEqual({
      code: "INVALID_ARGUMENT",
      error: "file_types cannot be used with a site target.",
      retryable: false,
    });
    expect(service.list).not.toHaveBeenCalled();
  });

  it.each(["text", "json"] as const)(
    "returns a scoped repository retry with original paths (%s)",
    async (format) => {
      const tool = createListTool(
        createService(async () => {
          throw new ListGraphQLError(
            "Package scope unavailable.",
            "SOURCE_INVENTORY_SCOPE_UNAVAILABLE",
            false,
            "https://github.com/danielgatis/rembg",
            "860b39d0",
          );
        }),
      );
      const result = await tool.handler(
        {
          target: "pypi:rembg@2.0.65",
          paths: ["rembg/sessions/"],
          after: "old-page",
          recursive: true,
          file_types: ["Source"],
          languages: ["Python"],
          intents: ["PRODUCTION"],
          limit: 50,
          wait_timeout_ms: 0,
          format,
        },
        {},
      );
      expect(result.isError).toBe(true);
      const message =
        format === "json"
          ? errorPayload(result).error
          : result.content[0]!.text.replace(/\s+/g, " ");
      expect(message).toContain(
        "GitHits could not determine which repository files belong to this package.",
      );
      expect(message).not.toContain("scope is unavailable");
      const action = `list ${JSON.stringify({ target: "github:danielgatis/rembg@860b39d0", paths: ["rembg/sessions/"], recursive: true, file_types: ["source"], languages: ["python"], intents: ["PRODUCTION"], limit: 50, wait_timeout_ms: 0, ...(format === "json" ? { format: "json" } : {}) })}`;
      if (format === "json")
        expect(errorPayload(result).details.action).toBe(action);
      else expect(result.content[0]!.text).toContain(action);
    },
  );
  it("advertises listing intent and current navigation routes", () => {
    const tool = createListTool(createService(async () => listResult()));
    const firstSentence = tool.description.slice(
      0,
      tool.description.indexOf(".") + 1,
    );
    const first80 = tool.description.slice(0, 80);

    expect(tool.name).toBe("list");
    expect(tool.annotations).toEqual({
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: true,
      destructiveHint: false,
    });
    expect(firstSentence).toBe(FIRST_SENTENCE);
    expect(firstSentence.length).toBeLessThanOrEqual(79);
    expect(first80).toStartWith(`${FIRST_SENTENCE} Use`);
    expect(first80).not.toContain("code_files");
    expect(first80).not.toContain("docs_list");
    expect(tool.description).not.toMatch(/code_files|docs_list/);
    expect(tool.description).toContain(
      "skip it when a usable path or symbol is known",
    );
    expect(tool.description).toContain("their package tree");
    expect(tool.description).toContain("the snapshot");
    expect(tool.description).toContain("both include source and docs");
    expect(tool.description).toContain("explicit site target");
    expect(tool.description).toContain("from the user or a docs search result");
    expect(tool.schema.paths?.description).toContain(
      "Literal paths and globs form a union",
    );
    expect(tool.schema.recursive?.description).toContain(
      "Without this, selected directories show immediate children",
    );
    expect(tool.schema.recursive?.description).toContain(
      "Glob depth is independent of recursion",
    );
    expect(tool.description).toContain(
      "Reuse returned read actions; paginate only for needed paths",
    );
    expect(tool.description).toContain(
      "a path without trailing / is a page, even if its source URL ends with /",
    );
    expect(tool.schema.format!.description).toContain(
      "code consumes raw fields",
    );
  });

  it("defines exactly ten fields with defaults, bounds, and empty values allowed", () => {
    const tool = createListTool(createService(async () => listResult()));
    const schema = z.object(tool.schema);
    const parsed = schema.parse({
      target: "npm:express@5.2.1",
      paths: [],
      recursive: false,
      file_types: [],
      languages: [],
      intents: [],
      after: "",
    });

    expect(Object.keys(tool.schema)).toEqual([
      "target",
      "paths",
      "recursive",
      "file_types",
      "languages",
      "intents",
      "limit",
      "after",
      "wait_timeout_ms",
      "format",
    ]);
    expect(tool.schema.target!.description).toContain("site:expressjs.com");
    expect(tool.schema.paths!.description).toContain(
      "Literal paths and globs form a union",
    );
    expect(tool.schema.paths!.description).toContain(
      "Only site paths accept a leading /",
    );
    expect(tool.schema.recursive!.description).toContain(
      "independent of recursion",
    );
    expect(tool.schema.file_types!.description).toContain(
      "Source inventories only",
    );
    expect(tool.schema.languages!.description).toContain(
      "Source inventories only",
    );
    expect(tool.schema.intents!.description).toContain(
      "Source inventories only",
    );
    expect(tool.schema.after!.description).toContain("same target, paths");
    expect(tool.schema.format!.description).toContain("Omit for text");
    expect(parsed.format).toBe("text");
    expect(parsed.paths).toEqual([]);
    expect(parsed.recursive).toBe(false);
    expect(parsed.after).toBe("");
    expect(
      schema.safeParse({ target: "site:docs.example", file_types: ["doc"] })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({
        target: "npm:x",
        paths: Array.from({ length: 1000 }, () => "a"),
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        target: "npm:x",
        paths: Array.from({ length: 1001 }, () => "a"),
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        target: "npm:x",
        file_types: Array.from({ length: 65 }, () => "source"),
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        target: "npm:x",
        languages: Array.from({ length: 65 }, () => "TypeScript"),
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ target: "npm:x", intents: ["PRODUCTION", "VENDOR"] })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({
        target: "npm:x",
        intents: Array.from({ length: 64 }, () => "TEST"),
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        target: "npm:x",
        intents: Array.from({ length: 65 }, () => "TEST"),
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ target: "npm:x", intents: ["integration-test"] })
        .success,
    ).toBe(false);
    expect(
      schema.safeParse({ target: "npm:x", limit: 1, wait_timeout_ms: 0 })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({
        target: "npm:x",
        limit: 500,
        wait_timeout_ms: 210_000,
      }).success,
    ).toBe(true);
    expect(schema.safeParse({ target: "npm:x", limit: 0 }).success).toBe(false);
    expect(schema.safeParse({ target: "npm:x", limit: 501 }).success).toBe(
      false,
    );
    expect(
      schema.safeParse({ target: "npm:x", wait_timeout_ms: -1 }).success,
    ).toBe(false);
    expect(() =>
      schema.parse({ target: "npm:x", wait_timeout_ms: 210_001 }),
    ).toThrow(/wait_timeout_ms[\s\S]*210000/);
  });

  it("normalizes empty arrays and cursor while preserving explicit recursive false", async () => {
    const response = listResult();
    const list = mock(async (_params: ListParams) => response);
    const tool = createListTool({ list });

    await tool.handler(
      {
        target: "npm:express@5.2.1",
        paths: [],
        recursive: false,
        file_types: [],
        languages: [],
        intents: [],
        after: "",
      },
      {},
    );

    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith({
      target: "npm:express@5.2.1",
      recursive: false,
      includeDetailedFields: false,
      includeTargetProvenance: true,
      includeReadActions: false,
      waitTimeoutMs: 30000,
    });
  });

  it("accepts a leading slash in a site selector", async () => {
    const list = mock(async (_params: ListParams) => listResult());
    const tool = createListTool({ list });

    await tool.handler(
      { target: "site:expressjs.com", paths: ["/en/resources/"] },
      {},
    );

    expect(list).toHaveBeenCalledWith({
      target: "site:expressjs.com",
      paths: ["en/resources/"],
      includeDetailedFields: false,
      includeTargetProvenance: true,
      includeReadActions: true,
      waitTimeoutMs: 30000,
    });
  });

  it("normalizes display-cased language and classification filters", async () => {
    const list = mock(async (_params: ListParams) => listResult());
    const tool = createListTool({ list });

    await tool.handler(
      {
        target: "npm:express",
        paths: ["lib/**/*.js"],
        languages: ["JavaScript"],
        file_types: ["SOURCE"],
      },
      {},
    );

    expect(list).toHaveBeenCalledWith({
      target: "npm:express",
      paths: ["lib/**/*.js"],
      languages: ["javascript"],
      fileTypes: ["source"],
      includeDetailedFields: false,
      includeTargetProvenance: true,
      includeReadActions: false,
      waitTimeoutMs: 30000,
    });
  });

  it("list provenance callers request source text provenance; list row adapters render SOURCE guidance", async () => {
    const response = listResult({
      entries: [
        { kind: "DIRECTORY", path: "src" },
        { kind: "FILE", path: "README.md" },
      ],
    });
    const list = mock(async (_params: ListParams) => response);
    const tool = createListTool({ list });

    const result = await tool.handler({ target: "npm:express@5.2.1" }, {});

    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith({
      target: "npm:express@5.2.1",
      includeDetailedFields: false,
      includeTargetProvenance: true,
      includeReadActions: false,
      waitTimeoutMs: 30000,
    });
    expect(result.content[0]?.text).toBe(
      formatListText(projectListResult(response), {
        useColors: false,
        syntax: "mcp",
      }),
    );
    expect(result.content[0]?.text).toBe(
      [
        "Sources:",
        "  - npm:express@5.2.1",
        'Read files: read target="npm:express@5.2.1" path=$path',
        "src/",
        "README.md",
      ].join("\n"),
    );
  });

  it("list provenance callers request site text provenance; list row adapters preserve read actions", async () => {
    const target = "site:expressjs.com/en/resources";
    const response = listResult({
      inventoryKind: "SITE",
      requestedTarget: target,
      canonicalTarget: "site:expressjs.com",
      entries: [
        {
          kind: "PAGE",
          path: "overview/",
          read: { target, path: "overview/" },
        },
        { kind: "DIRECTORY", path: "en/resources/guide/" },
      ],
    });
    const list = mock(async (_params: ListParams) => response);
    const tool = createListTool({ list });

    const result = await tool.handler({ target }, {});

    expect(list).toHaveBeenCalledWith({
      target,
      includeDetailedFields: false,
      includeTargetProvenance: true,
      includeReadActions: true,
      waitTimeoutMs: 30000,
    });
    expect(result.content[0]?.text).toBe(
      formatListText(projectListResult(response), {
        useColors: false,
        syntax: "mcp",
      }),
    );
    expect(result.content[0]?.text).toBe(
      [
        "Sources:",
        `  - ${target} (hosted documentation)`,
        `Read pages: read target=${JSON.stringify(target)} path=$path`,
        "overview/",
        "en/resources/guide/",
      ].join("\n"),
    );
  });

  it("list row adapters render ready empty SOURCE text", async () => {
    const response = listResult({
      inventoryKind: "SOURCE",
      requestedTarget: "npm:express@5.2.1",
      canonicalTarget: "npm:express@5.2.1",
      entries: [],
    });
    const tool = createListTool(createService(async () => response));

    const result = await tool.handler({ target: response.requestedTarget }, {});

    expect(result.content[0]?.text).toBe(
      ["No files.", "Sources:", "  - npm:express@5.2.1"].join("\n"),
    );
  });

  it.each<ListSiteWaitOutcome>([
    "COMPLETED",
    "DISCARDED",
    "CANCELLED",
    "TIMEOUT",
    "FAILED",
    "SUPERSEDED",
  ])(
    "list row adapters preserve awaited %s and render ready empty SITE text",
    async (outcome) => {
      const response = listResult({
        inventoryKind: "SITE",
        requestedTarget: "site:docs.example.test",
        canonicalTarget: null,
        preparation: {
          selected: 1,
          enqueued: 0,
          activeJobs: [],
          awaited: [{ mode: null, outcome }],
        },
      });
      const tool = createListTool(createService(async () => response));
      const json = await tool.handler(
        { target: response.requestedTarget, format: "json" },
        {},
      );
      expect(JSON.parse(json.content[0]?.text ?? "{}")).toEqual(response);
      const text = await tool.handler({ target: response.requestedTarget }, {});
      expect(text.content[0]?.text).toBe(
        [
          "No pages.",
          "Sources:",
          "  - site:docs.example.test (hosted documentation)",
        ].join("\n"),
      );
    },
  );

  it("list row adapters omit Sources for pending empty SITE inventories", async () => {
    const response = listResult({
      inventoryKind: "SITE",
      requestedTarget: "site:docs.example.test",
      canonicalTarget: null,
      codeIndexState: "INDEXING",
    });
    const tool = createListTool(createService(async () => response));

    const result = await tool.handler({ target: response.requestedTarget }, {});
    const text = result.content[0]?.text ?? "";

    expect(text).toStartWith("No pages available yet.");
    expect(text).toContain("Preparing:");
    expect(text).not.toContain("Sources:");
    expect(text).not.toContain("Read pages:");
  });

  it("list provenance callers keep detailed JSON with exact actions and the continuation cursor", async () => {
    const response = listResult({
      hasMore: true,
      nextCursor: "opaque-cursor",
      entries: [
        {
          kind: "FILE",
          path: "src/index.ts",
          read: {
            target: "github:expressjs/express@abc123",
            path: "src/index.ts",
          },
        },
        {
          kind: "DIRECTORY",
          path: "src/",
          browse: {
            target: "github:expressjs/express@abc123",
            paths: ["src/"],
          },
        },
      ],
    });
    const list = mock(async (_params: ListParams) => response);
    const tool = createListTool({ list });

    const result = await tool.handler(
      { target: "github:expressjs/express", format: "json" },
      {},
    );

    expect(list).toHaveBeenCalledWith({
      target: "github:expressjs/express",
      includeDetailedFields: true,
      includeTargetProvenance: true,
      includeReadActions: true,
      waitTimeoutMs: 30000,
    });
    expect(JSON.parse(result.content[0]?.text ?? "{}")).toEqual(
      projectListResult(response),
    );
    expect(JSON.parse(result.content[0]?.text ?? "{}")).toMatchObject({
      hasMore: true,
      nextCursor: "opaque-cursor",
      entries: [
        {
          read: {
            target: "github:expressjs/express@abc123",
            path: "src/index.ts",
          },
        },
        {
          browse: {
            target: "github:expressjs/express@abc123",
            paths: ["src/"],
          },
        },
      ],
    });
  });

  it.each(["text", "json"] as const)(
    "preserves backend shortcut failures in MCP %s",
    async (format) => {
      const list = mock(async (_params: ListParams): Promise<ListResult> => {
        throw new ListGraphQLError(
          "Launchpad default has no public Git repository",
          "VALIDATION_ERROR",
        );
      });
      const result = await createListTool({ list }).handler(
        { target: "LP:beautifulsoup", format },
        {},
      );
      const output = result.content[0]?.text ?? "";
      const message =
        format === "json"
          ? JSON.parse(output).error
          : output.replace(/\s+/g, " ");
      expect(result.isError).toBe(true);
      expect(message).toContain(
        "Launchpad default has no public Git repository",
      );
      expect(list).toHaveBeenCalledTimes(1);
      expect(list.mock.calls[0]?.[0].target).toBe("LP:beautifulsoup");
      if (format === "json")
        expect(JSON.parse(output).code).toBe("INVALID_ARGUMENT");
    },
  );

  it("maps invalid input, adds cursor reset guidance, and propagates caller cancellation", async () => {
    const unusedList = mock(async (_params: ListParams) => listResult());
    const invalidTool = createListTool({ list: unusedList });
    const invalid = await invalidTool.handler(
      {
        target: "npm:express",
        paths: ["  "],
        after: "opaque-cursor",
        format: "json",
      },
      {},
    );

    expect(invalid.isError).toBe(true);
    expect(errorPayload(invalid)).toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(errorPayload(invalid).error).not.toContain(
      "Retry once without `after`",
    );
    expect(unusedList).not.toHaveBeenCalled();

    const cursorError = createListTool({
      list: mock(async () => {
        throw new ListGraphQLError("Cursor expired.", "VALIDATION_ERROR");
      }),
    });
    const cursorResult = await cursorError.handler(
      { target: "npm:express", after: "opaque-cursor", format: "json" },
      {},
    );
    expect(errorPayload(cursorResult)).toMatchObject({
      code: "INVALID_ARGUMENT",
      error: expect.stringContaining("Retry once without `after`"),
    });

    const cancellation = new Error("caller cancelled");
    cancellation.name = "AbortError";
    const controller = new AbortController();
    controller.abort(cancellation);
    const cancelledTool = createListTool({
      list: mock(async () => {
        throw cancellation;
      }),
    });
    await expect(
      cancelledTool.handler(
        { target: "npm:express" },
        { signal: controller.signal },
      ),
    ).rejects.toBe(cancellation);
  });
});

describe("list indexing errors", () => {
  it.each([undefined, "text", "json"] as const)(
    "keeps zero-wait timing and cursor recovery in %s format",
    async (format) => {
      const indexingEstimate = {
        lowerSeconds: 33,
        upperSeconds: 85,
        elapsedSeconds: 4,
        sampleCount: 7,
        source: "same_repository_refs",
      };
      const list = mock(async (_params: ListParams): Promise<ListResult> => {
        throw new ListGraphQLError(
          "Repository is indexing, internal duration prose.",
          "PACKAGE_INDEXING",
          true,
          "https://github.com/example/example",
          undefined,
          "opaque-progress",
          "Backend preparation hint.",
          {
            indexingEstimate,
            availableVersions: [{ version: "1.0.1", ref: "v1.0.1" }],
            package: "npm:example",
          },
        );
      });
      const result = await createListTool({ list }).handler({
        target: "npm:example@1.0.2",
        wait_timeout_ms: 0,
        after: "opaque-cursor",
        format,
      });
      expect(list).toHaveBeenCalledTimes(1);
      expect(list).toHaveBeenCalledWith(
        expect.objectContaining({ waitTimeoutMs: 0, after: "opaque-cursor" }),
      );
      expect(result.isError).toBe(true);
      const text = result.content[0]!.text;
      if (format === "json")
        expect(JSON.parse(text)).toMatchObject({
          code: "INDEXING",
          details: {
            indexingEstimate,
            indexingRef: "opaque-progress",
            action: "Retry this list with wait_timeout_ms=100000. Omit after.",
          },
        });
      else {
        expect(text).toContain("No files available yet.");
        expect(text.replace(/\s+/g, " ")).toContain(
          "npm:example@1.0.2 (indexing, estimated total: 33-85s, elapsed: 4s)",
        );
        expect(text).toContain("Indexed alternatives: versions/refs 1.0.1");
        expect(text).toContain("Backend preparation hint.");
        expect(text).toEndWith(
          "Retry this list with wait_timeout_ms=100000. Omit after.",
        );
        expect(text).not.toContain("opaque-progress");
      }
    },
  );
});

describe("hosted list preparation errors", () => {
  it.each([undefined, "text", "json"] as const)(
    "keeps hosted preparation distinct from repository timing in %s format",
    async (format) => {
      const list = mock(async (_params: ListParams) => {
        throw new ListGraphQLError("Documentation is preparing.", "INDEXING");
      });
      const tool = createListTool({ list });
      const result = await tool.handler(
        { target: "site:expressjs.com", wait_timeout_ms: 0, format },
        {},
      );
      expect(list).toHaveBeenCalledTimes(1);
      expect(result.isError).toBe(true);
      const text = result.content[0]!.text;
      if (format === "json") {
        const payload = JSON.parse(text);
        expect(payload.code).toBe("INDEXING");
        expect(payload.details.indexingEstimates).toBeUndefined();
        expect(payload.details.indexingEstimate).toBeUndefined();
      } else {
        expect(text).toContain("No pages available yet.\n\nPreparing:");
        expect(text).toContain(
          "site:expressjs.com (preparing documentation, no estimate available)",
        );
        expect(text).not.toContain("(indexing,");
        expect(text).toEndWith("Retry this list with wait_timeout_ms=30000.");
      }
    },
  );
});
