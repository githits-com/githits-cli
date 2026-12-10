import { describe, expect, it, mock } from "bun:test";
import type {
  ResolveTargetResult,
  ResolveTargetService,
  ResolveTargetTarget,
} from "@githits/core-internal";
import {
  AuthenticationError,
  MalformedPackageIntelligenceResponseError,
  PackageIntelligenceFeatureFlagRequiredError,
  PackageIntelligenceNetworkError,
} from "@githits/core-internal";
import { z } from "zod";
import { buildResolveTargetSuccessPayload } from "../shared/resolve-target-response.js";
import {
  createResolveTargetTool,
  DESCRIPTION,
  formatResolveTargetMcpText,
  type ResolveTargetMcpArgs,
} from "./resolve-target.js";

function invoke(
  tool: ReturnType<typeof createResolveTargetTool>,
  args: ResolveTargetMcpArgs,
) {
  return tool.handler(args, undefined);
}

function parseResult(result: Awaited<ReturnType<typeof invoke>>): {
  code?: string;
  error?: string;
  retryable?: boolean;
} {
  return JSON.parse(result.content[0]?.text ?? "{}");
}

function result(
  overrides: Partial<ResolveTargetResult> = {},
): ResolveTargetResult {
  const best = {
    kind: "PACKAGE",
    canonicalKey: "npm:express",
    searchTarget: "npm:express",
    confidence: "EXACT",
  };
  return {
    best,
    protectedMatches: [best],
    targets: [
      {
        kind: best.kind,
        canonicalKey: best.canonicalKey,
        searchTarget: best.searchTarget,
        displayName: "express",
        description: "Fast web framework",
        registry: "NPM",
        stars: 66_000,
        downloadsLastMonth: 89_000_000,
        latestVersionMaliciousStatus: "CLEAR",
        docsAvailable: true,
        codeAvailable: true,
        match: { confidence: best.confidence },
      },
    ],
    targetsTruncated: false,
    ambiguous: false,
    ambiguousReason: "NOT_AMBIGUOUS",
    ...overrides,
  };
}

function createService(
  resolveTarget: ResolveTargetService["resolveTarget"] = mock(() =>
    Promise.resolve(result()),
  ),
): ResolveTargetService {
  return { resolveTarget };
}

describe("resolve_target MCP adapter", () => {
  it.each([
    { name: "omitted", format: undefined },
    { name: "text", format: "text" as const },
    { name: "json", format: "json" as const },
  ])("formats authentication failures when format is $name", async (mode) => {
    const resolveTarget = mock(() =>
      Promise.reject(
        new AuthenticationError("The host token was rejected.", "server"),
      ),
    );
    const tool = createResolveTargetTool(createService(resolveTarget));
    const response = await invoke(tool, {
      name: "express",
      ...(mode.format === undefined ? {} : { format: mode.format }),
    });
    const content = response.content[0]?.text ?? "";

    expect(resolveTarget).toHaveBeenCalledTimes(1);
    expect(response.isError).toBe(true);
    if (mode.format === "json") {
      expect(JSON.parse(content)).toEqual({
        error: "The host token was rejected.",
        code: "AUTH_REQUIRED",
        retryable: false,
        details: {
          authSource: "server",
          action:
            "Re-authenticate with `githits login` or update GITHITS_API_TOKEN if set. If this persists, contact support@githits.com.",
        },
      });
      return;
    }

    expect(content).toContain("The host token was rejected.");
    expect(content).toContain(
      "Re-authenticate with `githits login` or update GITHITS_API_TOKEN if set.",
    );
    expect(content).toContain("contact support@githits.com.");
    expect(content).not.toContain('"code":"AUTH_REQUIRED"');
  });

  it("describes the schema and agent-facing usage boundary", () => {
    const tool = createResolveTargetTool(createService());
    const schema = z.toJSONSchema(z.object(tool.schema));

    expect(tool.name).toBe("resolve_target");
    expect(tool.annotations).toEqual({
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: true,
      destructiveHint: false,
    });
    expect(DESCRIPTION.slice(0, 80)).toStartWith(
      "Resolve OSS dependency names to canonical package, repository, or docs targets.",
    );
    expect(DESCRIPTION.split(".")[0]!.length + 1).toBeLessThanOrEqual(79);
    expect(Object.keys(tool.schema)).toEqual([
      "name",
      "query",
      "registries",
      "preferred_kind",
      "intent_hints",
      "limit",
      "verbose",
      "format",
    ]);
    expect(schema.properties?.format).toMatchObject({
      default: "text",
      enum: ["text", "json"],
    });
    expect(tool.schema.format?.parse(undefined)).toBe("text");
    expect(tool.schema.format?.safeParse("text-v1").success).toBe(false);
    expect(tool.schema.format?.description).toBe(
      "Omit for text. Use json only when code consumes raw fields or text lacks a required field.",
    );
    expect(schema.properties?.query).toMatchObject({
      description: expect.stringContaining(
        "Ranking context only; does not expand retrieval",
      ),
    });
    const registriesSchema = schema.properties?.registries;
    if (typeof registriesSchema !== "object" || registriesSchema === null) {
      throw new Error("registries schema is missing");
    }
    const registriesDescription = registriesSchema.description ?? "";
    expect(registriesDescription).toContain(
      "constrains package candidates only",
    );
    expect(registriesDescription).toContain(
      "repository and site candidates remain eligible",
    );
    expect(schema.properties?.intent_hints).toMatchObject({
      description: expect.stringContaining(
        "Ranking hints only; do not expand retrieval",
      ),
    });
    expect(tool.description).not.toContain("Experimental");
    for (const phrase of [
      "OSS dependency names",
      "Use known canonical targets directly",
      "non-ambiguous EXACT or HIGH",
      "CLEAR or NOT_APPLICABLE",
      "missing statuses are non-actionable",
      "CLEAR is not a vulnerability-free claim",
      "MEDIUM and LOW require narrowing or an explicit choice",
      "never auto-select an ambiguous result",
      "A selected `site:` is docs-only",
      'source: "docs"',
      "returned read locators",
      "Inputs leave this machine; open-source targets only",
    ]) {
      expect(DESCRIPTION).toContain(phrase);
    }
    // Syntax, defaults and per-argument privacy stay in the selected schema.
    expect(tool.schema.name?.description).toContain(
      "not an already canonical target",
    );
    expect(tool.schema.name?.description).toContain("docs-site name");
    for (const key of ["query", "intent_hints"]) {
      expect(tool.schema[key]?.description).toContain(
        "Never include credentials, personal data, private code, or proprietary content",
      );
    }
  });

  it("uses compact service fields and renders a canonical MCP follow-up", async () => {
    const resolveTarget = mock(() => Promise.resolve(result()));
    const tool = createResolveTargetTool({ resolveTarget });

    const response = await invoke(tool, {
      name: " express ",
      query: "web framework",
      registries: [],
      preferred_kind: "",
      intent_hints: [" server", "server", " "],
      format: "text",
    });

    expect(resolveTarget).toHaveBeenCalledWith({
      name: "express",
      query: "web framework",
      limit: 8,
      intentHints: ["server"],
      includeDetailedFields: false,
      includeNameSimilarity: false,
    });
    const text = response.content[0]?.text ?? "";
    expect(text).toContain("Best match: npm:express [exact; package]");
    expect(text).toContain("protected exact-name match");
    expect(text).toContain("66k");
    expect(text).toContain("89M");
    expect(text).toContain("Fast web framework");
    expect(text).not.toContain("Warning:");
    expect(text).not.toContain("malicious");
    expect(text).toContain(
      'Next: pass the returned target "npm:express" to the next MCP tool.',
    );
    expect(text).not.toContain("githits ");

    await invoke(tool, { name: "express", format: "text", verbose: false });
    expect(resolveTarget).toHaveBeenLastCalledWith({
      name: "express",
      limit: 8,
      includeDetailedFields: false,
      includeNameSimilarity: false,
    });

    await invoke(tool, { name: "express", verbose: true });
    expect(resolveTarget).toHaveBeenLastCalledWith({
      name: "express",
      limit: 8,
      includeDetailedFields: false,
      includeNameSimilarity: true,
    });
  });

  it("renders coarse similarity only for verbose text without reranking", () => {
    const lodashEs: ResolveTargetTarget = {
      kind: "PACKAGE",
      canonicalKey: "npm:lodash-es",
      searchTarget: "npm:lodash-es",
      latestVersionMaliciousStatus: "CLEAR",
      docsAvailable: true,
      codeAvailable: true,
      match: { confidence: "MEDIUM", nameSimilarity: 0.333 },
    };
    const lodash: ResolveTargetTarget = {
      ...lodashEs,
      canonicalKey: "npm:lodash",
      searchTarget: "npm:lodash",
      match: { confidence: "MEDIUM", nameSimilarity: 0.4 },
    };
    const resolved = result({
      best: {
        kind: lodashEs.kind,
        canonicalKey: lodashEs.canonicalKey,
        searchTarget: lodashEs.searchTarget,
        confidence: "MEDIUM",
      },
      targets: [lodashEs, lodash],
      protectedMatches: [],
    });
    const compactText = formatResolveTargetMcpText(resolved, {
      name: "lodahs",
      verbose: false,
    });
    const text = formatResolveTargetMcpText(resolved, {
      name: "lodahs",
      verbose: true,
    });

    expect(compactText).not.toContain("name similarity");
    expect(compactText).not.toContain("coarse lexical support");
    expect(compactText).not.toContain("readiness");
    expect(text).toContain(
      "1. npm:lodash-es [medium; package] · docs available · indexed package snapshot · 33% name similarity",
    );
    expect(text).toContain(
      "2. npm:lodash [medium; package] · docs available · indexed package snapshot · 40% name similarity",
    );
    expect(text.indexOf("npm:lodash-es")).toBeLessThan(
      text.indexOf("npm:lodash ["),
    );
    expect(text.replace(/\s+/g, " ")).toContain(
      "Name similarity is coarse lexical support; candidate order follows broader backend policy.",
    );
    expect(text).not.toContain("readiness");
    expect(text.replace(/\s+/g, " ")).toContain(
      "never auto-select the best match",
    );
    expect(text).not.toContain(
      'pass the returned target "npm:lodash-es" to the next MCP tool',
    );
  });

  it("renders the same grouped relationship hierarchy and keeps related warnings non-blocking", () => {
    const site = {
      kind: "SITE",
      canonicalKey: "site:expressjs.com",
      searchTarget: "site:expressjs.com",
      confidence: "EXACT",
      latestVersionMaliciousStatus: "NOT_APPLICABLE",
      docsAvailable: true,
      codeAvailable: false,
      groupKey: "github:expressjs/express",
      docsPageCount: 128,
      match: { confidence: "EXACT" },
    };
    const relatedPackage: ResolveTargetTarget = {
      kind: "PACKAGE",
      canonicalKey: "npm:express",
      searchTarget: "npm:express",
      latestVersionMaliciousStatus: "UNKNOWN",
      docsAvailable: false,
      codeAvailable: false,
      groupKey: "github:expressjs/express",
    };
    const relatedRepository: ResolveTargetTarget = {
      kind: "REPOSITORY",
      canonicalKey: "github:expressjs/express",
      searchTarget: "github:expressjs/express",
      latestVersionMaliciousStatus: "NOT_APPLICABLE",
      docsAvailable: false,
      codeAvailable: true,
      groupKey: "github:expressjs/express",
      codeFileCount: 1_234,
    };
    const text = formatResolveTargetMcpText(
      result({
        best: site,
        protectedMatches: [],
        targets: [site, relatedPackage, relatedRepository],
        targetsTruncated: true,
      }),
      { name: "expressjs" },
    );

    expect(text).toContain(
      "Targets:\n  1. site:expressjs.com [exact; site] · docs 128 pages\n     Related targets:",
    );
    expect(text).toContain("npm:express [related; package]");
    expect(text.replace(/\s+/g, " ")).toContain(
      "Warning: Malicious-content status is uncertain. Verify the advisory details before using this version.",
    );
    expect(text).toContain(
      "github:expressjs/express [related; repository] · indexed repository snapshot (1.2k files)",
    );
    expect(text).toContain(
      "Note: Additional related targets were omitted; direct matches are complete.",
    );
    expect(text.replace(/\s+/g, " ")).toContain(
      'Next: call search with target "site:expressjs.com" and source "docs", then call read for relevant results.',
    );
    expect(text).not.toContain("Some candidates are not actionable");
  });

  it("emits direct canonical next actions only for EXACT and HIGH results", () => {
    for (const confidence of ["EXACT", "HIGH"] as const) {
      const best = {
        kind: "PACKAGE",
        canonicalKey: "npm:express",
        searchTarget: "npm:express",
        confidence,
      };
      const bestCandidate = {
        ...best,
        latestVersionMaliciousStatus: "CLEAR",
        docsAvailable: false,
        codeAvailable: false,
        match: { confidence },
      };
      const text = formatResolveTargetMcpText(
        result({ best, targets: [bestCandidate], protectedMatches: [] }),
        { name: "express" },
      );

      expect(text).toContain(
        `Best match: npm:express [${confidence.toLowerCase()}; package].`,
      );
      expect(text).toContain(
        'Next: pass the returned target "npm:express" to the next MCP tool.',
      );
      expect(text).not.toContain("Unconfirmed ranked targets:");
      expect(text).not.toContain("Warning:");
      expect(text).not.toContain("malicious");
    }
  });

  it("routes an actionable site through docs search and read", () => {
    const site = {
      kind: "SITE" as const,
      canonicalKey: "site:expressjs.com",
      searchTarget: "site:expressjs.com",
      confidence: "EXACT" as const,
      latestVersionMaliciousStatus: "NOT_APPLICABLE" as const,
      docsAvailable: true,
      codeAvailable: false,
      match: { confidence: "EXACT" },
    };
    const text = formatResolveTargetMcpText(
      result({ best: site, targets: [site], protectedMatches: [] }),
      { name: "Express docs" },
    );

    expect(text.replace(/\s+/g, " ")).toContain(
      'Next: call search with target "site:expressjs.com" and source "docs", then call read for relevant results.',
    );
    expect(text).not.toContain("pass the returned target");
  });

  it("renders repository code availability at repository scope", () => {
    const repository: ResolveTargetTarget = {
      kind: "REPOSITORY",
      canonicalKey: "github:openai/codex",
      searchTarget: "github:openai/codex",
      latestVersionMaliciousStatus: "NOT_APPLICABLE",
      docsAvailable: false,
      codeAvailable: true,
      match: { confidence: "EXACT" },
    };
    const text = formatResolveTargetMcpText(
      result({
        best: {
          kind: repository.kind,
          canonicalKey: repository.canonicalKey,
          searchTarget: repository.searchTarget,
          confidence: "EXACT",
        },
        targets: [repository],
        protectedMatches: [],
      }),
      { name: "codex" },
    );

    expect(text).toContain("indexed repository snapshot");
    expect(text).not.toContain("readiness");
  });

  it("fails closed for affected, unknown, and future malicious statuses", () => {
    const expectedEvidence = new Map([
      [
        "AFFECTED",
        "Malicious content affects the latest version. Do not use the latest version. Verify another version against the linked evidence.",
      ],
      [
        "UNKNOWN",
        "Malicious-content status is uncertain. Verify the advisory details before using this version.",
      ],
      [
        "REVIEW_REQUIRED",
        "Unrecognized malicious-content status: REVIEW_REQUIRED. Do not use this target.",
      ],
    ]);

    for (const [latestVersionMaliciousStatus, evidence] of expectedEvidence) {
      const best = {
        kind: "PACKAGE",
        canonicalKey: "npm:express",
        searchTarget: "npm:express",
        confidence: "EXACT",
      };
      const text = formatResolveTargetMcpText(
        result({
          best,
          targets: [
            {
              ...best,
              latestVersionMaliciousStatus,
              docsAvailable: false,
              codeAvailable: false,
              match: { confidence: "EXACT" },
            },
          ],
          protectedMatches: [],
        }),
        { name: "express" },
      );

      expect(text.replace(/\s+/g, " ")).toContain(evidence);
      expect(text).toContain("Warning:");
      expect(text).toContain("Targets:\n  1. npm:express");
      expect(text).not.toContain("Next:");
      expect(text).not.toContain("pass the returned target");
      expect(text).not.toContain("next MCP tool");
    }
  });

  it("renders malicious advisory links and unknown reasons without a handoff", () => {
    const best = {
      kind: "PACKAGE",
      canonicalKey: "npm:lookalike",
      searchTarget: "npm:lookalike",
      confidence: "EXACT",
    };
    const text = formatResolveTargetMcpText(
      result({
        best,
        targets: [
          {
            ...best,
            latestVersionMaliciousStatus: "UNKNOWN",
            latestVersionMaliciousEvidence: {
              advisories: [
                {
                  osvId: "MAL-2026-1234",
                  classificationReasons: ["MISSING_DISPLAYED_VERSION"],
                },
              ],
              totalCount: 1,
              truncated: false,
            },
            docsAvailable: false,
            codeAvailable: false,
            match: { confidence: "EXACT" },
          },
        ],
        protectedMatches: [],
      }),
      { name: "lookalike" },
    );

    expect(text.replace(/\s+/g, " ")).toContain(
      "Warning: Malicious-content status is uncertain — MAL-2026-1234 (latest version missing): https://osv.dev/vulnerability/MAL-2026-1234. Verify the advisory details before using this version.",
    );
    expect(text).not.toContain("Next:");
    expect(text).not.toContain("next MCP tool");
  });

  it("does not synthesize protected references into MEDIUM and LOW presentation targets", () => {
    for (const confidence of ["MEDIUM", "LOW"] as const) {
      const best = {
        kind: "PACKAGE",
        canonicalKey: "npm:express",
        searchTarget: "npm:express",
        confidence,
      };
      const text = formatResolveTargetMcpText(
        result({
          best,
          targets: [
            {
              kind: best.kind,
              canonicalKey: best.canonicalKey,
              searchTarget: best.searchTarget,
              latestVersionMaliciousStatus: "CLEAR",
              docsAvailable: false,
              codeAvailable: false,
              match: { confidence },
            },
            {
              kind: "REPOSITORY",
              canonicalKey: "github:expressjs/express",
              searchTarget: "github:expressjs/express",
              latestVersionMaliciousStatus: "NOT_APPLICABLE",
              docsAvailable: false,
              codeAvailable: false,
              match: { confidence },
            },
          ],
          protectedMatches: [
            {
              kind: "PACKAGE",
              canonicalKey: "jsr:@express/core",
              searchTarget: "jsr:@express/core",
              confidence: "EXACT",
            },
          ],
        }),
        { name: "express" },
      );

      expect(text).toContain("Targets:\n  1. npm:express");
      expect(text).not.toContain("Unconfirmed ranked candidates:");
      expect(text).not.toContain("jsr:@express/core");
      expect(text).not.toContain("\nCandidates:\n");
      expect(text).not.toContain("Warning:");
      expect(text).toContain(
        "Next: narrow the name or filters, or explicitly choose a candidate",
      );
      expect(text).not.toContain(
        'pass the returned target "npm:express" to the next MCP tool',
      );
      expect(text).not.toContain("next MCP tool");
    }
  });

  it("requires narrowing or an explicit choice for actionable MEDIUM and LOW candidates", () => {
    for (const confidence of ["MEDIUM", "LOW"] as const) {
      const best = {
        kind: "PACKAGE",
        canonicalKey: "npm:express",
        searchTarget: "npm:express",
        confidence,
      };
      const text = formatResolveTargetMcpText(
        result({
          best,
          targets: [
            {
              ...best,
              latestVersionMaliciousStatus: "CLEAR",
              docsAvailable: false,
              codeAvailable: false,
              match: { confidence },
            },
          ],
          protectedMatches: [],
        }),
        { name: "express" },
      );

      expect(text).toContain("Targets:\n  1. npm:express");
      expect(text).not.toContain("Unconfirmed ranked candidates:");
      expect(text).toContain("Next: narrow the name or filters");
      expect(text).toContain("explicitly choose a candidate");
      expect(text.replace(/\s+/g, " ")).toContain(
        "never auto-select the best match",
      );
    }
  });

  it("requests detailed fields only for JSON and reuses the stable payload", async () => {
    const service: ResolveTargetService = {
      resolveTarget: mock(() => Promise.resolve(result())),
    };
    const tool = createResolveTargetTool(service);

    const response = await invoke(tool, { name: "express", format: "json" });

    expect(service.resolveTarget).toHaveBeenCalledWith({
      name: "express",
      limit: 8,
      includeDetailedFields: true,
      includeNameSimilarity: true,
    });
    expect(response.content[0]?.text).toBe(
      JSON.stringify(buildResolveTargetSuccessPayload(result())),
    );
    expect(JSON.parse(response.content[0]?.text ?? "{}")).toMatchObject({
      candidates: [
        {
          target: "npm:express",
          latestVersionMaliciousStatus: "clear",
        },
      ],
    });
  });

  it("preserves ambiguous resolution guidance without guessing", () => {
    const ambiguous = result({
      best: undefined,
      targets: [
        {
          kind: "PACKAGE",
          canonicalKey: "npm:express",
          searchTarget: "npm:express",
          latestVersionMaliciousStatus: "CLEAR",
          docsAvailable: false,
          codeAvailable: false,
          match: { confidence: "HIGH" },
        },
        {
          kind: "REPOSITORY",
          canonicalKey: "github:expressjs/express",
          searchTarget: "github:expressjs/express",
          latestVersionMaliciousStatus: "NOT_APPLICABLE",
          docsAvailable: false,
          codeAvailable: false,
          match: { confidence: "HIGH" },
        },
      ],
      protectedMatches: [],
      ambiguous: true,
      ambiguousReason: "CLOSE_CANDIDATES",
    });
    const ambiguousText = formatResolveTargetMcpText(ambiguous, {
      name: "express",
    });
    expect(ambiguousText).toContain("Ambiguous:");
    expect(ambiguousText).toContain("explicitly choose a candidate");
    expect(ambiguousText).not.toContain("Best match:");
    expect(ambiguousText).not.toContain("candidate 1");
  });

  it("preserves ambiguous guidance when the best result has LOW confidence", () => {
    const best = {
      kind: "PACKAGE",
      canonicalKey: "npm:express",
      searchTarget: "npm:express",
      confidence: "LOW",
    };
    const text = formatResolveTargetMcpText(
      result({
        best,
        targets: [
          {
            kind: "PACKAGE",
            canonicalKey: "npm:express",
            searchTarget: "npm:express",
            latestVersionMaliciousStatus: "CLEAR",
            docsAvailable: false,
            codeAvailable: false,
            match: { confidence: "LOW" },
          },
        ],
        protectedMatches: [],
        ambiguous: true,
        ambiguousReason: "LOW_CONFIDENCE",
      }),
      { name: "express" },
    );

    expect(text).toStartWith("Ambiguous: low confidence.\n");
    expect(text).not.toContain("multiple candidates");
    expect(text.match(/Next:/g)).toHaveLength(1);
    expect(text).toContain("Targets:\n  1. npm:express [low; package]");
    expect(text).toContain(
      "Next: narrow the name or filters, or explicitly choose a candidate",
    );
    expect(text).not.toContain("Warning:");
    expect(text).not.toContain("Unconfirmed ranked candidates:");
    expect(text).not.toContain(
      'pass the returned target "npm:express" to the next MCP tool',
    );
  });

  it("corrects spelling or filters for empty resolution without adding ranking context", async () => {
    const tool = createResolveTargetTool(
      createService(() =>
        Promise.resolve(
          result({
            best: undefined,
            targets: [],
            protectedMatches: [],
          }),
        ),
      ),
    );
    const response = await invoke(tool, { name: "missing" });
    expect(response.isError).toBeUndefined();
    expect(response.content[0]?.text).toContain("No targets found");
    expect(response.content[0]?.text).toContain(
      "Next: check spelling or registry filters",
    );
    expect(response.content[0]?.text?.replace(/\s+/g, " ")).toContain(
      "query, preferred kind, and intent hints only rank existing candidates",
    );
    expect(response.content[0]?.text).not.toContain("include more context");
    expect(response.content[0]?.text?.match(/Next:/g)).toHaveLength(1);
    expect(response.content[0]?.text).not.toContain("no target was invented");
  });

  it("maps builder and service failures to structured MCP errors", async () => {
    const service = createService(() =>
      Promise.reject(new Error("auth failed")),
    );
    const tool = createResolveTargetTool(service);

    const invalid = await invoke(tool, { name: " ", format: "text" });
    expect(invalid.isError).toBe(true);
    expect(invalid.content[0]?.text).toContain("Target name is required.");

    const serviceError = await invoke(tool, {
      name: "express",
      format: "text",
    });
    expect(serviceError.isError).toBe(true);
    expect(serviceError.content[0]?.text).toContain("auth failed");
    expect(serviceError.content[0]?.text).not.toContain('"code":"UNKNOWN"');

    for (const [error, code] of [
      [new AuthenticationError("login required"), "AUTH_REQUIRED"],
      [
        new PackageIntelligenceFeatureFlagRequiredError("feature required"),
        "ACCESS_DENIED",
      ],
      [new PackageIntelligenceNetworkError("offline"), "NETWORK"],
      [
        new MalformedPackageIntelligenceResponseError("bad response"),
        "PROTOCOL_ERROR",
      ],
    ] as const) {
      const mappedTool = createResolveTargetTool(
        createService(() => Promise.reject(error)),
      );
      const mapped = await invoke(mappedTool, {
        name: "express",
        format: "json",
      });
      expect(mapped.isError).toBe(true);
      expect(parseResult(mapped).code).toBe(code);
    }
  });

  it("keeps invalid MCP values in the structured argument envelope", async () => {
    const tool = createResolveTargetTool(createService());
    for (const args of [
      { name: "express", registries: ["foobar"] },
      { name: "express", preferred_kind: "workspace" },
      { name: "express", limit: 1.5 },
      { name: "express", limit: 21 },
    ]) {
      const response = await invoke(tool, { ...args, format: "json" });
      expect(response.isError).toBe(true);
      expect(parseResult(response).code).toBe("INVALID_ARGUMENT");
    }

    const preferredKind = await invoke(tool, {
      name: "express",
      preferred_kind: "workspace",
      format: "json",
    });
    expect(parseResult(preferredKind)).toEqual({
      code: "INVALID_ARGUMENT",
      error:
        "Preferred kind expects package, repository, or site. Got 'workspace'.",
      retryable: false,
    });
  });

  it("renders the complete backend-bounded target list without a client cap", () => {
    const targets: ResolveTargetTarget[] = Array.from(
      { length: 30 },
      (_, index) => ({
        kind: "PACKAGE",
        canonicalKey: `npm:library-${index}`,
        searchTarget: `npm:library-${index}`,
        latestVersionMaliciousStatus: "CLEAR",
        docsAvailable: false,
        codeAvailable: false,
        match: { confidence: "HIGH" },
      }),
    );
    const references = targets.map((target) => ({
      kind: target.kind,
      canonicalKey: target.canonicalKey,
      searchTarget: target.searchTarget,
      confidence: "HIGH",
    }));
    const text = formatResolveTargetMcpText(
      result({
        best: references[0],
        targets,
        protectedMatches: references,
      }),
      { name: "library" },
    );

    expect(text).not.toContain("additional candidate entries omitted");
    expect(text).toContain("npm:library-29");
  });

  it("sanitizes backend strings and bounds descriptions", () => {
    const hostile: ResolveTargetResult = result({
      best: {
        kind: "PACKAGE",
        canonicalKey: "npm:x\u001b[31m",
        searchTarget: "npm:x\u001b[31m",
        confidence: "EXACT",
      },
      protectedMatches: [],
      targets: [
        {
          kind: "PACKAGE",
          canonicalKey: "npm:x\u001b[31m",
          searchTarget: "npm:x\u001b[31m",
          latestVersionMaliciousStatus: "CLEAR",
          description: `first\n${"x".repeat(300)}\u0007`,
          docsAvailable: true,
          codeAvailable: false,
          match: { confidence: "EXACT" },
        },
      ],
    });
    const text = formatResolveTargetMcpText(hostile, { name: "x" });
    expect(text).not.toContain("\u001b");
    expect(text).not.toContain("\u0007");
    expect(text).toContain("npm:x [exact; package]");
    expect(text.replace(/\s+/g, " ")).toContain("first x");
    expect(text.length).toBeLessThan(700);
  });
});
