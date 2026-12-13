import { describe, expect, it } from "bun:test";
import { projectUnifiedSearchPresentation } from "./unified-search-presentation.js";
import type {
  UnifiedSearchCompletedPresentation,
  UnifiedSearchErrorPayload,
  UnifiedSearchHitPresentation,
  UnifiedSearchIncompletePresentation,
  UnifiedSearchSourceStatusPayload,
} from "./unified-search-response.js";
import {
  renderUnifiedSearchError,
  renderUnifiedSearchPresentationText,
  renderUnifiedSearchSuccess,
} from "./unified-search-text.js";

function codeHit(
  overrides: Partial<UnifiedSearchHitPresentation> = {},
): UnifiedSearchHitPresentation {
  return {
    type: "repository_code",
    target: "cline/cline@v3.4.2",
    title: "applyEdit",
    readTarget: {
      target: "github:cline/cline@v3.4.2",
      path: "src/integrations/diff/strategies/multi-search-replace.ts",
      startLine: 142,
      endLine: 156,
    },
    locator: {
      registry: "npm",
      packageName: "cline",
      version: "v3.4.2",
      filePath: "src/integrations/diff/strategies/multi-search-replace.ts",
      startLine: 142,
      endLine: 156,
      kind: "function",
    },
    ...overrides,
  };
}

function matchedEvidence(
  startLine: number,
  endLine: number,
  text: string,
): UnifiedSearchHitPresentation["repositoryEvidence"] {
  return {
    semanticContext: null,
    bm25MatchFields: ["SOURCE_IDENTIFIER"],
    matchedSource: {
      startLine,
      endLine,
      matchLine: startLine,
      rangeKind: "syntax_context",
      matchSpansTruncated: false,
      linesOmittedBefore: false,
      linesOmittedAfter: false,
      lines: text.split("\n").map((text, index) => ({
        lineNumber: startLine + index,
        text,
        highlights: index === 0 ? [[0, 1]] : [],
        prefixTruncated: false,
        suffixTruncated: false,
      })),
    },
  };
}

function docsHit(
  overrides: Partial<UnifiedSearchHitPresentation> = {},
): UnifiedSearchHitPresentation {
  return {
    type: "documentation_page",
    target: "aider-AI/aider@v0.55.0",
    title: "Edit Formats",
    readTarget: {
      target: "https://aider.chat/docs/more/edit-formats.html",
      selector: "Edit Formats",
    },
    documentationPreview: {
      text: "Compares whole-file, diff-fenced, udiff, and editblock formats.",
      highlights: [],
    },
    locator: {
      pageId: "aider/edit-formats",
      sourceUrl: "https://aider.chat/docs/more/edit-formats.html",
      sourceKind: "hosted",
    },
    ...overrides,
  };
}

function completed(
  results: UnifiedSearchHitPresentation[],
  overrides: Partial<UnifiedSearchCompletedPresentation> = {},
): UnifiedSearchCompletedPresentation {
  return {
    query: { raw: "diff myers" },
    completed: true,
    partialResults: false,
    hasMore: false,
    results,
    ...overrides,
  };
}

function incomplete(
  overrides: Partial<UnifiedSearchIncompletePresentation> = {},
): UnifiedSearchIncompletePresentation {
  return {
    query: { raw: "router" },
    completed: false,
    hasMore: false,
    results: [],
    searchRef: "ref_abc-123",
    progress: {
      status: "INDEXING",
      targetsReady: 0,
      targetsTotal: 1,
      elapsedMs: 8200,
    },
    ...overrides,
  };
}

function source(
  overrides: Partial<UnifiedSearchSourceStatusPayload> = {},
): UnifiedSearchSourceStatusPayload {
  return {
    source: "code",
    targetLabel: "npm:express@4.18.2",
    ...overrides,
  };
}

function n8nActiveEmpty(): UnifiedSearchIncompletePresentation {
  return incomplete({
    query: { raw: "human review approval node output" },
    searchRef: "fabUr1S3MEVeSgD93pMoSQ",
    partialResults: false,
    results: [],
    progress: {
      status: "INDEXING",
      targetsReady: 0,
      targetsTotal: 1,
      elapsedMs: 8200,
      targets: [
        {
          requested: "npm:n8n",
          resolvedRequested: "npm:n8n@2.36.7",
          freshness: "INDEXING",
          availableVersions: [
            { version: "2.26.9", ref: "v2.26.9" },
            { version: "2.26.5", ref: "v2.26.5" },
            { version: "2.23.2", ref: "v2.23.2" },
            { version: "2.22.6", ref: "v2.22.6" },
            { version: "2.21.7", ref: "v2.21.7" },
          ],
          availableRefs: [{ ref: "HEAD" }, { ref: "master" }],
        },
      ],
    },
    sourceStatus: [
      source({
        source: "code",
        targetLabel: "npm:n8n@2.36.7",
        indexingStatus: "INDEXING",
        codeIndexState: "PENDING",
        resultCount: 0,
      }),
      source({
        source: "docs",
        targetLabel: "npm:n8n@2.36.7",
        targetResolution: {
          freshness: "indexing",
          freshnessReason: "latest_version_indexing",
          indexingRef: "indexing-ref-hidden",
          availableVersions: [
            { version: "2.26.9", ref: "v2.26.9" },
            { version: "2.26.5", ref: "v2.26.5" },
            { version: "2.23.2", ref: "v2.23.2" },
            { version: "2.22.6", ref: "v2.22.6" },
          ],
          availableRefs: [{ ref: "HEAD" }, { ref: "master" }],
        },
        contributors: [
          {
            kind: "DOCPACK",
            state: "READY",
            resultCount: 0,
            siteKey: "n8n.io",
            siteUrl: "https://n8n.io",
            coverage: { coverageState: "CAPPED", pagesCrawled: 1480 },
          },
          {
            kind: "REPOSITORY_DOCS",
            state: "PENDING",
            resultCount: 0,
            repositoryUrl: "https://github.com/n8n-io/n8n",
          },
        ],
      }),
    ],
    evidenceNotice: "Opaque evidence notice.",
  });
}

function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}

const ANSI_SGR_PATTERN = new RegExp(
  `${String.fromCharCode(0x1b)}\\[[0-9;]*m`,
  "g",
);

describe("renderUnifiedSearchSuccess", () => {
  it.each(["terminal-with-recovery", "completed-with-hits"])(
    "keeps wait guidance for mixed-source %s",
    (shape) => {
      const sourceStatus = [
        source({
          targetLabel: "npm:missing",
          source: "code",
          codeIndexState: "NOT_FOUND",
          resultCount: 0,
        }),
        source({
          targetLabel: "npm:waiting",
          source: "code",
          codeIndexState: "INDEXING",
          resultCount: 0,
        }),
      ];
      const progress = {
        status: "TIMEOUT",
        targetsReady: 0,
        targetsTotal: 2,
        elapsedMs: 30000,
        indexingEstimates: [
          {
            kind: "REPOSITORY" as const,
            targets: ["npm:waiting"],
            estimate: { lowerSeconds: 30, upperSeconds: 85 },
          },
        ],
      };
      const payload =
        shape === "terminal-with-recovery"
          ? incomplete({ sourceStatus, progress, partialResults: true })
          : completed([codeHit()], { sourceStatus });
      for (const actionSyntax of ["cli", "mcp"] as const) {
        const text = renderUnifiedSearchSuccess(payload, {
          actionSyntax,
          width: 200,
        });
        if (shape === "terminal-with-recovery")
          expect(text).toContain("estimated total: 30-85s");
        expect(text).toContain("Repeat the search for targets still preparing");
        const wait = shape === "terminal-with-recovery" ? 100000 : 30000;
        expect(text).toContain(
          actionSyntax === "mcp" ? `wait_timeout_ms=${wait}` : `--wait ${wait}`,
        );
        expect(text).toContain("npm:missing");
        if (shape === "completed-with-hits") expect(text).toContain("Found 1");
      }
    },
  );
  it.each([undefined, 85, 200])(
    "gives terminal preparation a bounded new-search wait (upper %s)",
    (upperSeconds) => {
      const result = incomplete({
        progress: {
          status: "TIMEOUT",
          targetsReady: 0,
          targetsTotal: 1,
          elapsedMs: 30000,
          indexingEstimates: [
            {
              kind: "REPOSITORY",
              targets: ["npm:express"],
              ...(upperSeconds === undefined
                ? { unavailableReason: "NO_HISTORY" as const }
                : { estimate: { lowerSeconds: 30, upperSeconds } }),
            },
          ],
        },
      });
      for (const actionSyntax of ["mcp", "cli"] as const) {
        const text = renderUnifiedSearchSuccess(result, { actionSyntax });
        expect(text).toContain(
          upperSeconds === undefined
            ? "no estimate yet"
            : `estimated total: 30-${upperSeconds}s`,
        );
        const wait =
          upperSeconds === undefined
            ? 30000
            : upperSeconds === 85
              ? 100000
              : 120000;
        expect(text).toContain(
          actionSyntax === "cli" ? `--wait ${wait}` : `wait_timeout_ms=${wait}`,
        );
        expect(text).not.toContain("search_status");
      }
    },
  );
  it("renders completed Express results as compact ranked source-backed hits", () => {
    const repoSummary =
      "5.0.0-alpha.4 / 2017-03-01\n" +
      "==========================\n" +
      "  * remove:\n" +
      "    - Remove Express 3.x middleware error stubs\n" +
      "  * deps: router@~1.3.0\n" +
      '    - Add `next("router")` to exit from router';
    const results: UnifiedSearchHitPresentation[] = [
      ...Array.from({ length: 5 }, (_, index) =>
        index === 0
          ? {
              type: "repository_doc",
              target: "npm:express@5.2.1",
              title: "5.0.0-alpha.4 / 2017-03-01",
              readTarget: {
                target:
                  "github:expressjs/express@dbac741a49a5a64336b70c06e85c2e2706e36336",
                path: "History.md",
                startLine: 169,
                endLine: 179,
              },
              repositoryEvidence: matchedEvidence(169, 179, repoSummary),
              locator: {
                registry: "npm",
                packageName: "express",
                version: "5.2.1",
                filePath: "History.md",
                startLine: 169,
                endLine: 179,
              },
            }
          : {
              type: "repository_doc",
              target: "npm:express@5.2.1",
              title: `History entry ${index}`,
              readTarget: {
                target:
                  "github:expressjs/express@dbac741a49a5a64336b70c06e85c2e2706e36336",
                path: "History.md",
                startLine: 180 + index,
                endLine: 185 + index,
              },
              locator: {
                filePath: "History.md",
                startLine: 180 + index,
                endLine: 185 + index,
              },
            },
      ),
      ...Array.from({ length: 5 }, (_, index) => ({
        type: "documentation_page",
        target: "npm:express@5.2.1",
        title: index === 0 ? "router.use()" : `Router docs ${index}`,
        readTarget: {
          target: `https://expressjs.com/en/api/router/${index}`,
          selector: index === 0 ? "router.use()" : `Router docs ${index}`,
        },
        documentationPreview: {
          text:
            index === 0 ? "### router.use()" : `Router docs ${index} details`,
          highlights: [],
        },
        locator: {
          pageId: `opaque-page-${index}`,
          sourceUrl: `https://expressjs.com/en/api/router/${index}`,
        },
      })),
    ];
    const text = renderUnifiedSearchSuccess(
      completed(results, {
        hasMore: true,
        nextOffset: 10,
        sourceStatus: [
          source({
            source: "docs",
            targetLabel: "npm:express@5.2.1",
            contributors: [
              {
                kind: "DOCPACK",
                state: "SEARCHED",
                resultCount: 5,
                siteKey: "expressjs.com",
                siteUrl: "https://expressjs.com",
              },
              {
                kind: "REPOSITORY_DOCS",
                state: "SEARCHED",
                resultCount: 5,
                repositoryUrl: "https://github.com/expressjs/express",
                commitSha: "dbac741a49a5a64336b70c06e85c2e2706e36336",
              },
            ],
          }),
        ],
      }),
    );

    expect(text.split("\n")[0]).toBe(
      "Found 5 repository documentation results and 5 documentation results.",
    );
    expect(text).toContain(
      "Sources:\n  - site:expressjs.com (requested: npm:express@5.2.1)\n  - github:expressjs/express@dbac741a (requested: npm:express@5.2.1)",
    );
    expect(text).toContain(
      "[1] npm:express@5.2.1 History.md:169-179 [repo doc] - 5.0.0-alpha.4 / 2017-03-01",
    );
    expect(text).toContain(
      "[6] https://expressjs.com/en/api/router/0 [docs page] npm:express - router.use()",
    );
    expect(text).toContain("171 |   * remove:");
    expect(text).toContain(
      "172 |     - Remove Express 3.x middleware error stubs",
    );
    expect(text).not.toContain("githits docs read");
    expect(text).not.toContain("docs_read");
    expect(text.split("\n\nRead:")[0]).not.toContain("  read target=");
    expect(text).not.toContain("### router.use()");
    expect(text.match(/offset=10/g)).toHaveLength(1);
    expect(text.length).toBeLessThan(3459);
  });

  it("renders pi-mono matched evidence after its exact locator", () => {
    const filePath = "packages/coding-agent/src/core/compaction/compaction.ts";
    const text = renderUnifiedSearchSuccess(
      completed([
        codeHit({
          target: "github:badlogic/pi-mono@853a80d",
          title: "compact",
          repositoryEvidence: matchedEvidence(
            920,
            930,
            "// Merge into single summary\nawait generateSummaryWithUsage();",
          ),
          locator: {
            repoUrl: "https://github.com/badlogic/pi-mono",
            gitRef: "853a80d",
            filePath,
            repositoryFilePath: filePath,
            startLine: 920,
            endLine: 930,
            evidenceRange: {
              startLine: 920,
              endLine: 930,
              matchLine: 924,
              rangeKind: "match_window",
              matchSpansTruncated: false,
            },
            indexedRange: { startLine: 900, endLine: 940 },
            symbolContext: {
              name: "compact",
              kind: "function",
              relation: "encloses_match",
              definitionRange: {
                filePath,
                repositoryFilePath: filePath,
                startLine: 858,
                endLine: 964,
              },
            },
          },
        }),
      ]),
      { width: 200 },
    );

    const header = `[1] github:badlogic/pi-mono@853a80d ${filePath}:920-930 [repo code]`;
    expect(text).toContain(header);
    expect(text.indexOf(header)).toBeLessThan(
      text.indexOf("// Merge into single summary"),
    );
    expect(text).not.toContain("indexedRange");
    expect(text).not.toContain("defined at");
  });

  it("keeps fallback Express windows unverified and distinguishes a proven router hit", () => {
    const unmatched = [0, 1, 2].map((index) =>
      codeHit({
        target: "npm:express@5.2.1",
        locator: {
          filePath: `lib/auth-${index}.js`,
          startLine: 10,
          endLine: 20,
          // The backend's null matchLine/rangeKind normalize to absent fields.
          evidenceRange: {
            startLine: 10,
            endLine: 20,
            matchSpansTruncated: false,
          },
        },
        repositoryEvidence: {
          semanticContext: null,
          bm25MatchFields:
            index === 0 ? ["FILE_PATH", "SOURCE_IDENTIFIER"] : ["FILE_PATH"],
          matchedSource: null,
        },
      }),
    );
    const proven = codeHit({
      target: "npm:express@5.2.1",
      locator: { filePath: "test/app.router.js", startLine: 877, endLine: 880 },
      repositoryEvidence: matchedEvidence(879, 879, "next('router')"),
    });
    const text = renderUnifiedSearchSuccess(
      completed([...unmatched, proven], {
        query: { raw: "clearAutoLoginAuthSessionMetadata" },
      }),
    );

    expect(text).toContain(
      "lib/auth-0.js:10-20 [repo code, candidate; visible terms: auth]",
    );
    expect(text).toContain(
      "lib/auth-1.js:10-20 [repo code, candidate; visible terms: auth]",
    );
    expect(text).toContain(
      "lib/auth-2.js:10-20 [repo code, candidate; visible terms: auth]",
    );
    expect(text).not.toContain("session metadata");
    expect(text).not.toContain("clear auth session");
    expect(text).not.toContain("remove stored auth");
    expect(text).not.toContain("Context (source match unverified):");
    expect(text).not.toContain("Source not shown.");
    expect(text).toContain("test/app.router.js:879 [repo code]");
    expect(text).toContain("> 879 | next('router')");
  });

  it("names a same-file candidate declaration on the header without claiming a match", () => {
    const hit = codeHit({
      target: "npm:githits@0.21.0",
      title: "AuthSessionStore",
      locator: {
        filePath: "src/auth.ts",
        startLine: 17,
        endLine: 27,
        symbolContext: {
          name: "AuthSessionStore",
          qualifiedPath: "AuthSessionStore",
          kind: "interface",
          relation: "associated_with_indexed_chunk",
          definitionRange: {
            filePath: "src/auth.ts",
            repositoryFilePath: "src/auth.ts",
            startLine: 17,
            endLine: 29,
          },
        },
      },
      repositoryEvidence: {
        semanticContext: null,
        bm25MatchFields: ["SYMBOL_NAME", "SOURCE_IDENTIFIER"],
        matchedSource: null,
      },
    });
    const render = (): string =>
      renderUnifiedSearchSuccess(
        completed([hit], { query: { raw: "AuthSessionStore" } }),
      );
    expect(render()).toContain(
      "src/auth.ts:17-27 [repo code, candidate; visible terms: auth, session, store] - interface AuthSessionStore",
    );
    expect(render().split("\n\nRead:")[0]!.split("\n")).toHaveLength(3);
    hit.locator.symbolContext!.definitionRange!.filePath = "src/other.ts";
    hit.locator.symbolContext!.definitionRange!.repositoryFilePath =
      "src/other.ts";
    expect(render()).not.toContain("- interface AuthSessionStore");
    hit.locator.symbolContext!.definitionRange!.filePath = "src/auth.ts";
    hit.locator.symbolContext!.definitionRange!.repositoryFilePath =
      "src/auth.ts";
    hit.locator.symbolContext!.definitionRange!.endLine = 20;
    expect(render()).not.toContain("- interface AuthSessionStore");
  });

  it("does not imply that a cross-file associated definition shares the evidence file", () => {
    const text = renderUnifiedSearchSuccess(
      completed([
        codeHit({
          title: "associated",
          locator: {
            filePath: "src/evidence.ts",
            startLine: 20,
            endLine: 22,
            evidenceRange: {
              startLine: 20,
              endLine: 22,
              matchSpansTruncated: false,
            },
            symbolContext: {
              name: "associated",
              kind: "function",
              relation: "associated_with_indexed_chunk",
              definitionRange: {
                filePath: "src/definition.ts",
                repositoryFilePath: "src/definition.ts",
                startLine: 1,
                endLine: 50,
              },
            },
          },
        }),
      ]),
      { width: 200 },
    );

    expect(text).toContain(
      "src/evidence.ts:20-22 [repo code] - associated (function)",
    );
    expect(text).not.toContain("lines 1-50");
  });

  it("combines Phoenix qualified paths with title arity for docstring evidence", () => {
    const filePath = "lib/mix/tasks/phx.gen.auth/injector.ex";
    const hit = codeHit({
      target: "hex:phoenix@1.8.13",
      title: "router_plug_inject/2",
      highlights: { title: [[0, 6]] },
      locator: {
        filePath,
        repositoryFilePath: filePath,
        startLine: 95,
        endLine: 97,
        evidenceRange: {
          startLine: 95,
          endLine: 97,
          matchLine: 96,
          rangeKind: "source_doc_match_window",
          matchSpansTruncated: false,
        },
        indexedRange: { startLine: 100, endLine: 115 },
        symbolContext: {
          name: "router_plug_inject",
          qualifiedPath: "Mix.Tasks.Phx.Gen.Auth.Injector.router_plug_inject",
          kind: "function",
          relation: "associated_with_indexed_chunk",
          definitionRange: {
            filePath,
            repositoryFilePath: filePath,
            startLine: 100,
            endLine: 115,
          },
        },
      },
    });
    const payload = completed([hit]);
    const text = renderUnifiedSearchSuccess(payload, { width: 200 });

    expect(text).toContain(
      `[1] hex:phoenix@1.8.13 ${filePath}:95-97 [repo code] - Mix.Tasks.Phx.Gen.Auth.Injector.router_plug_inject/2 (function at lines 100-115)`,
    );

    const colored = renderUnifiedSearchSuccess(payload, {
      useColors: true,
      width: 200,
    });
    expect(colored).toContain(
      `Mix.Tasks.Phx.Gen.Auth.Injector.\u001b[1m\u001b[33mrouter\u001b[0m_plug_inject/2`,
    );

    const wrapped = renderUnifiedSearchSuccess(payload, { width: 80 });
    expect(wrapped).toContain(
      `[1] hex:phoenix@1.8.13 ${filePath}:95-97 [repo code] -\n  Mix.Tasks.Phx.Gen.Auth.Injector.router_plug_inject/2`,
    );

    const equalRangeText = renderUnifiedSearchSuccess(
      completed([
        codeHit({
          target: "hex:phoenix@1.8.13",
          title: "router_plug_help_text/2",
          locator: {
            filePath,
            startLine: 121,
            endLine: 131,
            evidenceRange: {
              startLine: 121,
              endLine: 131,
              matchSpansTruncated: false,
            },
            indexedRange: { startLine: 121, endLine: 131 },
            symbolContext: {
              name: "router_plug_help_text",
              qualifiedPath:
                "Mix.Tasks.Phx.Gen.Auth.Injector.router_plug_help_text",
              kind: "function",
              relation: "encloses_match",
              definitionRange: {
                filePath,
                repositoryFilePath: filePath,
                startLine: 121,
                endLine: 131,
              },
            },
          },
        }),
      ]),
      { width: 200 },
    );
    expect(equalRangeText).toContain(
      `[1] hex:phoenix@1.8.13 ${filePath}:121-131 [repo code] - Mix.Tasks.Phx.Gen.Auth.Injector.router_plug_help_text/2 (function)`,
    );
    expect(equalRangeText.match(/121-131/g)).toHaveLength(1);
  });

  it("does not manufacture qualified identities from name-prefix collisions", () => {
    const text = renderUnifiedSearchSuccess(
      completed([
        codeHit({
          title: "getUser",
          locator: {
            filePath: "src/api.ts",
            startLine: 20,
            endLine: 22,
            symbolContext: {
              name: "get",
              qualifiedPath: "Api.get",
              kind: "function",
              relation: "associated_with_indexed_chunk",
            },
          },
        }),
      ]),
      { width: 200 },
    );

    expect(text).toContain("src/api.ts:20-22 [repo code] - getUser (function)");
    expect(text).not.toContain("Api.getUser");
  });

  it("uses evidence ranges for associated, identity-only, and absent-symbol hits", () => {
    const associated = codeHit({
      title: "associated",
      locator: {
        filePath: "src/associated.ts",
        startLine: 10,
        endLine: 12,
        evidenceRange: {
          startLine: 10,
          endLine: 12,
          matchSpansTruncated: true,
        },
        indexedRange: { startLine: 1, endLine: 50 },
        symbolContext: {
          name: "associated",
          qualifiedPath: "Example.associated",
          kind: "function",
          relation: "associated_with_indexed_chunk",
          definitionRange: {
            filePath: "src/associated.ts",
            repositoryFilePath: "packages/pkg/src/associated.ts",
            startLine: 1,
            endLine: 50,
          },
        },
      },
    });
    const identityOnly = codeHit({
      title: "identityOnly",
      locator: {
        filePath: "src/identity.ts",
        startLine: 20,
        endLine: 21,
        symbolContext: {
          name: "identityOnly",
          relation: "associated_with_indexed_chunk",
        },
      },
    });
    const absent = codeHit({
      title: "top-level evidence",
      locator: {
        filePath: "src/top-level.ts",
        startLine: 1,
        endLine: 1,
      },
    });

    const text = renderUnifiedSearchSuccess(
      completed([associated, identityOnly, absent]),
      { width: 200 },
    );

    expect(text).toContain(
      "[1] cline/cline@v3.4.2 src/associated.ts:10-12 [repo code] - Example.associated (function at lines 1-50)",
    );
    expect(text).toContain(
      "[2] cline/cline@v3.4.2 src/identity.ts:20-21 [repo code] - identityOnly",
    );
    expect(text).toContain(
      "[3] cline/cline@v3.4.2 src/top-level.ts:1 [repo code] - top-level evidence",
    );
    expect(text).not.toContain("defined at");
  });

  it("collapses equal definition and evidence ranges only in text", () => {
    const filePath = "src/router.ts";
    const text = renderUnifiedSearchSuccess(
      completed([
        codeHit({
          title: "router",
          locator: {
            filePath,
            repositoryFilePath: filePath,
            startLine: 42,
            endLine: 57,
            evidenceRange: {
              startLine: 42,
              endLine: 57,
              matchSpansTruncated: false,
            },
            symbolContext: {
              name: "router",
              kind: "function",
              relation: "encloses_match",
              definitionRange: {
                filePath,
                repositoryFilePath: filePath,
                startLine: 42,
                endLine: 57,
              },
            },
          },
        }),
      ]),
    );

    expect(text.match(/42-57/g)).toHaveLength(1);
    expect(text).toContain("router (function)");
  });

  it("uses package addressing for the reported repository docs in CLI and MCP", () => {
    const commitSha = "3ed7535d66dbf08d7d793a6a985e999eb0276243";
    const hits: UnifiedSearchHitPresentation[] = [
      {
        path: "docs/implementation/auth.md",
        title: "Token Lifecycle",
        start: 42,
        end: 52,
      },
      {
        path: "docs/implementation/config.md",
        title: "Local Storage",
        start: 69,
        end: 79,
      },
    ].map(({ path, title, start, end }) => ({
      type: "repository_doc",
      target: "npm:githits@0.22.1",
      title,
      readTarget: {
        target: `github:githits-com/githits-cli@${commitSha}`,
        path,
        startLine: start,
        endLine: end,
      },
      locator: {
        registry: "npm",
        packageName: "githits",
        version: "0.22.1",
        pageId: `github:githits-com/githits-cli@${commitSha}/${path}`,
        docsReadTarget: `github:githits-com/githits-cli@${commitSha}/${path}`,
        repoUrl: "https://github.com/githits-com/githits-cli",
        commitSha,
        filePath: path,
        repositoryFilePath: path,
        startLine: start,
        endLine: end,
      },
      repositoryEvidence: { semanticContext: null, matchedSource: null },
    }));
    for (const actionSyntax of ["cli", "mcp"] as const) {
      const text = renderUnifiedSearchSuccess(completed(hits), {
        actionSyntax,
        width: 200,
      });
      expect(text).toContain(
        "[1] npm:githits@0.22.1 docs/implementation/auth.md:42-52 [repo doc, candidate] - Token Lifecycle",
      );
      expect(text).toContain(
        "[2] npm:githits@0.22.1 docs/implementation/config.md:69-79 [repo doc, candidate] - Local Storage",
      );
      expect(text.split("\n\nRead:")[0]).not.toContain("  githits read ");
      expect(text.split("\n\nRead:")[0]).not.toContain("  read target=");
    }
  });

  it("shows the package-relative monorepo docs path", () => {
    const text = renderUnifiedSearchSuccess(
      completed([
        {
          type: "repository_doc",
          target: "npm:pkg@1.2.3",
          locator: {
            registry: "npm",
            packageName: "pkg",
            version: "1.2.3",
            docsReadTarget:
              "github:owner/monorepo@commit/packages/pkg/docs/auth.md",
            filePath: "docs/auth.md",
            repositoryFilePath: "packages/pkg/docs/auth.md",
            startLine: 42,
            endLine: 52,
          },
          readTarget: {
            target: "github:owner/monorepo@commit",
            path: "packages/pkg/docs/auth.md",
            startLine: 42,
            endLine: 52,
          },
        },
      ]),
    );
    expect(text).toContain("[1] npm:pkg@1.2.3 docs/auth.md:42-52 [repo doc]");
    expect(text.split("\n\nRead:")[0]).not.toContain("  read target=");
  });

  it("keeps repo-doc producer evidence while omitting its backend action", () => {
    const target =
      "github:pallets/flask@22d924701a6ae2e4cd01e9a15bbaf3946094af65/docs/design.rst";
    const text = renderUnifiedSearchSuccess(
      completed([
        {
          type: "repository_doc",
          target: "pypi:flask@3.1.3",
          title: "design.rst",
          locator: {
            pageId: target,
            docsReadTarget: target,
            filePath: "docs/design.rst",
            startLine: 83,
            endLine: 93,
          },
          readTarget: {
            target:
              "github:pallets/flask@22d924701a6ae2e4cd01e9a15bbaf3946094af65",
            path: "docs/design.rst",
            startLine: 83,
            endLine: 93,
          },
        },
      ]),
    );
    expect(text).toContain(
      "[1] pypi:flask@3.1.3 docs/design.rst:83-93 [repo doc] - design.rst",
    );
    expect(text.split("\n\nRead:")[0]).not.toContain("  read target=");
  });

  it("does not promote repository documentation with associated symbol metadata", () => {
    const text = renderUnifiedSearchSuccess(
      completed([
        {
          type: "repository_doc",
          target: "npm:express@5.2.1",
          title: "5.0.0-alpha.4 / 2017-03-01",
          readTarget: null,
          locator: {
            pageId: "history-release",
            filePath: "History.md",
            startLine: 169,
            endLine: 179,
            symbolContext: {
              name: "5.0.0-alpha.4 / 2017-03-01",
              kind: "module",
              relation: "encloses_match",
              definitionRange: {
                filePath: "History.md",
                repositoryFilePath: "History.md",
                startLine: 166,
                endLine: 182,
              },
            },
          },
        },
      ]),
    );

    expect(text).toContain(
      "[1] npm:express@5.2.1 History.md:169-179 [repo doc] - 5.0.0-alpha.4 / 2017-03-01",
    );
    expect(text).not.toContain("  follow-up unavailable:");
    expect(text).not.toContain("defined at");
  });

  it("keeps contributor-less documentation in detailed target state", () => {
    const text = renderUnifiedSearchSuccess(
      completed([docsHit({ target: "npm:express@5.2.1" })], {
        sourceStatus: [
          source({
            source: "docs",
            targetLabel: "npm:express@5.2.1",
            resultCount: 1,
          }),
        ],
      }),
    );

    expect(text).toContain("Sources:\n  - npm:express@5.2.1");
  });

  it("does not repeat a standalone site identity in compact output", () => {
    const text = renderUnifiedSearchSuccess(
      completed([docsHit({ target: "site:hono.dev" })], {
        sourceStatus: [
          source({
            source: "docs",
            targetLabel: "site:hono.dev",
            contributors: [
              {
                kind: "DOCPACK",
                state: "SEARCHED",
                resultCount: 1,
                siteUrl: "https://hono.dev",
              },
            ],
          }),
        ],
      }),
    );

    expect(text).toContain("Sources:\n  - site:hono.dev");
    expect(text).not.toContain("site:hono.dev - site:hono.dev");
  });

  it("uses the sole pinned repository source instead of its unpinned target", () => {
    const text = renderUnifiedSearchSuccess(
      completed([docsHit({ target: "github:axios/axios" })], {
        sourceStatus: [
          source({
            source: "docs",
            targetLabel: "github:axios/axios",
            contributors: [
              {
                kind: "REPOSITORY_DOCS",
                state: "SEARCHED",
                resultCount: 1,
                repositoryUrl: "https://github.com/axios/axios",
                commitSha: "fede1d1500000000000000000000000000000000",
              },
            ],
          }),
        ],
      }),
    );

    expect(text).toContain("Sources:\n  - github:axios/axios@fede1d15");
    expect(text).not.toContain(
      "github:axios/axios - github:axios/axios@fede1d15",
    );
  });

  it("keeps a pinned repository target beside its resolved commit", () => {
    const text = renderUnifiedSearchSuccess(
      completed([docsHit({ target: "github:axios/axios@v1.7.9" })], {
        sourceStatus: [
          source({
            source: "docs",
            targetLabel: "github:axios/axios@v1.7.9",
            contributors: [
              {
                kind: "REPOSITORY_DOCS",
                state: "SEARCHED",
                resultCount: 1,
                repositoryUrl: "https://github.com/axios/axios",
                commitSha: "b2cb45d500000000000000000000000000000000",
              },
            ],
          }),
        ],
      }),
    );

    expect(text).toContain(
      "Sources:\n  - github:axios/axios@b2cb45d5 (requested: github:axios/axios@v1.7.9)",
    );
  });

  it("keeps repository docs without a commit in detailed target state", () => {
    const text = renderUnifiedSearchSuccess(
      completed([docsHit({ target: "github:axios/axios@main" })], {
        sourceStatus: [
          source({
            source: "docs",
            targetLabel: "github:axios/axios@main",
            contributors: [
              {
                kind: "REPOSITORY_DOCS",
                state: "SEARCHED",
                resultCount: 1,
                repositoryUrl: "https://github.com/axios/axios",
              },
            ],
          }),
        ],
      }),
    );

    expect(text).toContain(
      "Sources:\n  - github:axios/axios (requested: github:axios/axios@main)",
    );
    expect(text).toContain("Sources:");
  });

  it("keeps concrete provenance grouped with each healthy target", () => {
    const text = renderUnifiedSearchSuccess(
      completed(
        [
          docsHit({ target: "npm:one@1.0.0" }),
          docsHit({ target: "npm:two@2.0.0" }),
        ],
        {
          sourceStatus: [
            source({
              source: "docs",
              targetLabel: "npm:one@1.0.0",
              contributors: [
                {
                  kind: "DOCPACK",
                  state: "SEARCHED",
                  resultCount: 1,
                  siteUrl: "https://docs.one.example",
                },
              ],
            }),
            source({
              source: "docs",
              targetLabel: "npm:two@2.0.0",
              contributors: [
                {
                  kind: "DOCPACK",
                  state: "SEARCHED",
                  resultCount: 1,
                  siteUrl: "https://docs.two.example",
                },
              ],
            }),
          ],
        },
      ),
      { width: 160 },
    );

    expect(text).toContain(
      "Sources:\n  - site:docs.one.example (requested: npm:one@1.0.0)\n  - site:docs.two.example (requested: npm:two@2.0.0)",
    );
    expect(text).not.toContain("\n- npm:one@1.0.0");
    expect(text).not.toContain("\n- npm:two@2.0.0");
  });

  it("starts completed hits with the outcome and preserves hit anatomy", () => {
    const text = renderUnifiedSearchSuccess(completed([codeHit()]));

    expect(firstLine(text)).toContain("Found 1");
    expect(firstLine(text)).not.toContain("search |");
    expect(text).toContain(
      "[1] cline/cline@v3.4.2 src/integrations/diff/strategies/multi-search-replace.ts:142-156 [repo code] -\n  applyEdit",
    );
    expect(text).toContain("Source not shown.");
    expect(text).not.toContain("Search/replace block parser");
    expect(text).not.toContain("searchRef=");
  });

  it("does not append a separator when progress is not rendered after hits", () => {
    const payload = completed([codeHit()]);
    const presentation = projectUnifiedSearchPresentation(payload);
    const text = renderUnifiedSearchPresentationText(
      {
        ...presentation,
        progress: { targetsReady: 1, targetsTotal: 1, elapsedMs: 20 },
      },
      { results: payload.results },
    );

    expect(text.split("\n\nRead:")[0]).toBe(
      "Found 1 code result.\n\n" +
        "[1] cline/cline@v3.4.2 src/integrations/diff/strategies/multi-search-replace.ts:142-156 [repo code] -\n" +
        "  applyEdit\n" +
        "  Source not shown.",
    );
    expect(text.endsWith("\n")).toBe(false);
  });

  it("uses singular labels for one repository doc and one docs page", () => {
    const repoText = renderUnifiedSearchSuccess(
      completed([
        {
          type: "repository_doc",
          target: "npm:express@5.2.1",
          title: "History.md",
          locator: { filePath: "History.md", startLine: 169, endLine: 179 },
          readTarget: {
            target: "github:expressjs/express@v5.2.1",
            path: "History.md",
            startLine: 169,
            endLine: 179,
          },
        },
      ]),
    );
    const docsText = renderUnifiedSearchSuccess(completed([docsHit()]));

    expect(firstLine(repoText)).toBe(
      "Found 1 repository documentation result.",
    );
    expect(firstLine(docsText)).toBe("Found 1 documentation result.");
    expect(firstLine(renderUnifiedSearchSuccess(completed([codeHit()])))).toBe(
      "Found 1 code result.",
    );
    expect(
      firstLine(
        renderUnifiedSearchSuccess(
          completed([codeHit({ type: "repository_symbol" })]),
        ),
      ),
    ).toBe("Found 1 symbol result.");
  });

  it("uses ASCII separators without changing Unicode payload text", () => {
    const text = renderUnifiedSearchSuccess(
      completed([
        codeHit({
          title: "Überprüfung · human review",
        }),
        {
          type: "repository_doc",
          target: "npm:express@5.2.1",
          title: "Résumé",
          locator: { filePath: "History.md", startLine: 1 },
          readTarget: {
            target: "github:expressjs/express@v5.2.1",
            path: "History.md",
            startLine: 1,
          },
        },
        docsHit({
          title: "Документация | API - section",
          documentationPreview: {
            text: "Café — маршрутизация",
            highlights: [],
          },
        }),
      ]),
    );

    expect(text).toContain(
      "[1] cline/cline@v3.4.2 src/integrations/diff/strategies/multi-search-replace.ts:142-156 [repo code] -\n  Überprüfung · human review",
    );
    expect(text).toContain(
      "[2] npm:express@5.2.1 History.md:1 [repo doc] - Résumé",
    );
    expect(text).toContain(
      "[3] https://aider.chat/docs/more/edit-formats.html [docs page] aider-AI/aider -\n  Документация | API - section",
    );
    expect(text).toContain("Café — маршрутизация");
    expect(text).toContain("Résumé");
  });

  it("keeps documentation targets compact unless multiple targets need attribution", () => {
    const single = renderUnifiedSearchSuccess(completed([docsHit()]));
    expect(single).toContain(
      "[1] https://aider.chat/docs/more/edit-formats.html [docs page] aider-AI/aider -\n  Edit Formats",
    );

    const multiple = renderUnifiedSearchSuccess(
      completed([
        docsHit(),
        docsHit({
          target: "npm:express@5.2.1",
          title: "Routing",
          readTarget: {
            target: "https://expressjs.com/en/guide/routing",
            selector: "Routing",
          },
          locator: {
            pageId: "express/routing",
            sourceUrl: "https://expressjs.com/en/guide/routing",
          },
        }),
      ]),
    );
    expect(multiple).toContain(
      "[1] https://aider.chat/docs/more/edit-formats.html [docs page] aider-AI/aider -\n  Edit Formats",
    );
    expect(multiple).toContain(
      "[2] https://expressjs.com/en/guide/routing [docs page] npm:express - Routing",
    );
  });

  it("reports unavailable action metadata without promoting a legacy page ID", () => {
    const text = renderUnifiedSearchSuccess(
      completed([
        docsHit({
          readTarget: null,
          locator: { pageId: "internal-page-id" },
        }),
      ]),
    );

    expect(text).toContain(
      "[1] documentation target unavailable [docs page] aider-AI/aider - source URL unavailable -\n  Edit Formats",
    );
    expect(text).not.toContain("  follow-up unavailable:");
  });

  it("renders the documentation target in the header", () => {
    const docsReadTarget =
      "https://aider.chat/docs/more/edit-formats.html?publisher=aider";
    const text = renderUnifiedSearchSuccess(
      completed([
        docsHit({
          locator: {
            pageId: "aider/edit-formats",
            docsReadTarget,
            sourceUrl: "https://aider.chat/docs/more/edit-formats.html",
          },
          readTarget: {
            target: docsReadTarget,
            selector: "Edit Formats",
          },
        }),
      ]),
    );

    expect(text).toContain(
      `[1] ${docsReadTarget} [docs page] aider-AI/aider - aider.chat/docs/more/edit-formats.html -`,
    );
    expect(text).not.toContain("[1] aider/edit-formats [docs page]");
    expect(text.split("\n\nRead:")[0]).not.toContain("  read target=");
  });

  it("keeps a hosted source fragment as provenance and selects the heading explicitly", () => {
    const docsReadTarget = "https://expressjs.com/en/5x/guide/routing/";
    const text = renderUnifiedSearchSuccess(
      completed([
        docsHit({
          target: "npm:express@5.2.1",
          locator: {
            pageId: "legacy-routing-id",
            docsReadTarget,
            sourceUrl: `${docsReadTarget}#route-handlers`,
          },
          readTarget: {
            target: docsReadTarget,
            selector: "route-handlers",
          },
        }),
      ]),
    );

    expect(text).toContain(
      `[1] ${docsReadTarget} [docs page] npm:express - #route-handlers -`,
    );
    expect(text.split("\n\nRead:")[0]).not.toContain("  read target=");
    expect(text).not.toContain("start_line=");
    expect(text).not.toContain("end_line=");
  });

  it("keeps docs page locators before a free-form title tail", () => {
    const text = renderUnifiedSearchSuccess(
      completed([
        docsHit({
          target: "npm:express@5.2.1",
          title: "router.route() | API - section",
          locator: {
            pageId: "386050",
            registry: "npm",
            packageName: "express",
            version: "5.2.1",
            sourceUrl: "https://expressjs.com/en/4x/api/router/#routerroute",
          },
          readTarget: {
            target: "https://expressjs.com/en/4x/api/router/",
            selector: "router.route()",
          },
        }),
      ]),
    );

    expect(text).toContain(
      "[1] https://expressjs.com/en/4x/api/router/ [docs page] npm:express - #routerroute -\n  router.route() | API - section",
    );
  });

  it("keeps repository symbol locators before a free-form title tail", () => {
    const text = renderUnifiedSearchSuccess(
      completed([
        codeHit({
          type: "repository_symbol",
          title: "parse | request - options",
          locator: { filePath: "src/index.ts", startLine: 10, endLine: 12 },
        }),
      ]),
    );

    expect(text).toContain(
      "[1] cline/cline@v3.4.2 src/index.ts:10-12 [repo symbol] -\n  parse | request - options",
    );
  });

  it("wraps long title tails without wrapping fixed locator prefixes", () => {
    const repoTitle =
      "Repository title that is deliberately long enough to wrap at terminal boundaries";
    const docsTitle =
      "Documentation title | API - deliberately long enough to wrap at terminal boundaries";
    const payload = completed([
      codeHit({
        type: "repository_symbol",
        title: repoTitle,
      }),
      docsHit({ title: docsTitle, documentationPreview: null }),
    ]);
    const repoPrefix =
      "[1] cline/cline@v3.4.2 src/integrations/diff/strategies/multi-search-replace.ts:142-156 [repo symbol] -";
    const docsPrefix =
      "[2] https://aider.chat/docs/more/edit-formats.html [docs page] aider-AI/aider -";

    for (const width of [40, 80]) {
      const text = renderUnifiedSearchSuccess(payload, {
        width,
        useColors: false,
      });
      const lines = text.split("\n");
      const repoPrefixIndex = lines.indexOf(repoPrefix);
      const docsPrefixIndex = lines.indexOf(docsPrefix);
      expect(repoPrefixIndex).toBeGreaterThanOrEqual(0);
      expect(docsPrefixIndex).toBeGreaterThanOrEqual(0);
      expect(lines[repoPrefixIndex + 1]).toMatch(/^ {2}Repository title that/);
      expect(lines[docsPrefixIndex + 1]).toMatch(
        /^ {2}Documentation title \| API -/,
      );
      expect(lines[repoPrefixIndex]).not.toContain(repoTitle);
      expect(lines[docsPrefixIndex]).not.toContain(docsTitle);
      const normalizedTitle = (start: number, end: number) =>
        lines
          .slice(start + 1, end)
          .filter(
            (line) =>
              line.startsWith("  ") && !line.startsWith("  read target="),
          )
          .map((line) => line.slice(2))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
      expect(normalizedTitle(repoPrefixIndex, docsPrefixIndex)).toBe(repoTitle);
      expect(normalizedTitle(docsPrefixIndex, lines.length)).toBe(docsTitle);
      expect(
        lines
          .slice(repoPrefixIndex + 1)
          .filter(
            (line) =>
              line.startsWith("  ") && !line.startsWith("  read target="),
          )
          .every((line) => line.length <= width),
      ).toBe(true);
    }

    expect(renderUnifiedSearchSuccess(payload)).toBe(
      renderUnifiedSearchSuccess(payload, { width: 80, useColors: false }),
    );

    const multiline = renderUnifiedSearchSuccess(
      completed([
        codeHit({
          title: "First title line\nSecond title line",
        }),
      ]),
      { width: 200, useColors: false },
    );
    expect(multiline).toContain(
      "[1] cline/cline@v3.4.2 src/integrations/diff/strategies/multi-search-replace.ts:142-156 [repo code] -\n" +
        "  First title line\n  Second title line",
    );
  });

  it("clips highlights to the title before adding annotations", () => {
    const result = completed([
      docsHit({ title: "send", highlights: { title: [[0, 5]] } }),
    ]);
    for (const width of [40, 200])
      expect(
        renderUnifiedSearchSuccess(result, { width, useColors: true }),
      ).toContain("\u001b[1m\u001b[33msend\u001b[0m");
  });

  it("starts a different file at its definition and preserves the remaining selection", () => {
    const hit = codeHit({
      readTarget: {
        target: "npm:pkg",
        path: "b.ts",
        startLine: 100,
        endLine: 1000,
      },
      locator: {
        filePath: "a.ts",
        evidenceRange: {
          startLine: 900,
          endLine: 900,
          matchSpansTruncated: false,
        },
      },
    });
    const text = renderUnifiedSearchSuccess(completed([hit]));
    expect(text).toContain('path="b.ts" start_line=100 end_line=399');
    expect(text).toContain("Continue: start_line=400 end_line=1000");
    expect(text).not.toContain("Earlier:");
  });

  it("uses grapheme title offsets before wrapping or adding a qualified name", () => {
    const title = "é👩‍💻send";
    const result = completed([
      docsHit({ title, highlights: { title: [[2, 6]] } }),
      codeHit({
        type: "repository_symbol",
        title,
        highlights: { title: [[2, 6]] },
        locator: {
          filePath: "src/a.ts",
          symbolContext: {
            name: title,
            qualifiedPath: `Client.${title}`,
            kind: "method",
            relation: "associated_with_indexed_chunk",
          },
        },
      }),
    ]);
    for (const width of [40, 200]) {
      const text = renderUnifiedSearchSuccess(result, {
        useColors: true,
        width,
      });
      const highlighted = "é👩‍💻\u001b[1m\u001b[33msend\u001b[0m";
      expect(text.split(highlighted)).toHaveLength(3);
      expect(text).toContain(`Client.${highlighted}`);
      expect(Bun.stripANSI(text)).toBe(
        renderUnifiedSearchSuccess(result, { width }),
      );
    }
  });

  it("bounds the MCP read footer around evidence but preserves the full CLI action", () => {
    const result = completed([
      codeHit({
        readTarget: {
          target: "npm:pkg",
          path: "a.ts",
          startLine: 1,
          endLine: 900,
        },
        locator: {
          filePath: "a.ts",
          evidenceRange: {
            startLine: 500,
            endLine: 500,
            matchSpansTruncated: false,
          },
        },
      }),
    ]);
    expect(renderUnifiedSearchSuccess(result)).toContain(
      'read target="npm:pkg" path="a.ts" start_line=351 end_line=650',
    );
    expect(renderUnifiedSearchSuccess(result)).toContain(
      "Earlier: start_line=1 end_line=350",
    );
    expect(renderUnifiedSearchSuccess(result)).toContain(
      "Continue: start_line=651 end_line=900",
    );
    expect(
      renderUnifiedSearchSuccess(result, { actionSyntax: "cli" }),
    ).not.toContain("Continue:");
    expect(
      renderUnifiedSearchSuccess(result, { actionSyntax: "cli" }),
    ).toContain("githits read 'npm:pkg' 'a.ts' --lines 1-900");
  });

  it("keeps semantic ANSI styling and title match highlights in headers", () => {
    const text = renderUnifiedSearchSuccess(
      completed([
        codeHit({
          title: "applyEdit",
          highlights: { title: [[0, 5]] },
        }),
        docsHit({
          title: "Edit Formats",
          highlights: { title: [[0, 4]] },
        }),
      ]),
      { useColors: true, width: 200 },
    );
    const reset = "\u001b[0m";
    const locator = "\u001b[1m\u001b[36m";
    const matched = "\u001b[1m\u001b[33m";
    const secondary = "\u001b[2m";

    expect(text).toContain(
      `[1] ${locator}cline/cline@v3.4.2${reset} ${locator}src/integrations/diff/strategies/multi-search-replace.ts:142-156${reset} ${secondary}[repo code]${reset} - ${matched}apply${reset}Edit`,
    );
    expect(text).toContain(
      `[2] ${locator}https://aider.chat/docs/more/edit-formats.html${reset} ${secondary}[docs page]${reset} ${secondary}aider-AI/aider${reset} - ${matched}Edit${reset} Formats`,
    );
    expect(text.replace(ANSI_SGR_PATTERN, "")).toBe(
      renderUnifiedSearchSuccess(
        completed([
          codeHit({
            title: "applyEdit",
            highlights: { title: [[0, 5]] },
          }),
          docsHit({
            title: "Edit Formats",
            highlights: { title: [[0, 4]] },
          }),
        ]),
        { useColors: false, width: 200 },
      ),
    );
  });

  it("marks repository hits whose human location is unavailable", () => {
    const text = renderUnifiedSearchSuccess(
      completed([codeHit({ locator: {} })]),
    );

    expect(text).toContain(
      "[1] cline/cline@v3.4.2 location unavailable [repo code] - applyEdit",
    );
  });

  it("renders completed empty evidence once and uses model pivots", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        query: {
          raw: "diff myers",
          filters: { kind: "function" },
        },
        sourceStatus: [
          source({
            source: "code",
            targetLabel: "npm:express@5.2.1",
            codeIndexState: "CURRENT",
            resultCount: 0,
          }),
        ],
      }),
    );

    expect(firstLine(text)).toBe("No results found.");
    expect(text).not.toContain("Sources:");
    expect(text.replace(/\s+/g, " ")).toContain(
      "- npm:express@5.2.1 searched: code",
    );
    expect(text.replace(/\s+/g, " ")).toContain(
      'Try: shorten or broaden query; remove restrictive filters; use source="symbol"; use grep.',
    );
    expect(text).not.toContain('query="');
    expect(text).not.toContain("Do not repeat");
  });

  it("source and warning provenance renders symbol readiness separately", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        query: { raw: "router", sources: ["symbol"] },
        sourceStatus: [
          source({
            source: "symbol",
            codeIndexState: "CURRENT",
            resultCount: 0,
          }),
        ],
      }),
    );

    expect(text).not.toContain("Sources:");
    expect(text.replace(/\s+/g, " ")).toContain(
      "- npm:express@4.18.2 searched: symbols",
    );
    expect(text.replace(/\s+/g, " ")).toContain(
      "Try: shorten or broaden query; use grep.",
    );
    expect(text).not.toContain("repository docs");
  });

  it("source and warning provenance renders mixed code and symbol readiness", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        sourceStatus: [
          source({ source: "CODE", codeIndexState: "CURRENT" }),
          source({ source: "SYMBOL", codeIndexState: "CURRENT" }),
        ],
      }),
    );

    expect(text).not.toContain("Sources:");
    expect(text.replace(/\s+/g, " ")).toContain(
      "- npm:express@4.18.2 searched: code, symbols",
    );
    expect(text.replace(/\s+/g, " ")).toContain(
      'Try: shorten or broaden query; use source="symbol"; use grep.',
    );
  });

  it("source and warning provenance renders lane and target attribution", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        sourceStatus: [
          source({
            source: "DOCS",
            targetLabel: "npm:express",
            ignoredFilters: ["fileIntent"],
          }),
          source({
            source: "SYMBOL",
            targetLabel: "npm:express",
            ignoredQueryFeatures: ["name"],
          }),
          source({
            source: "Future-Lane",
            targetLabel: "opaque-target",
            incompatibleFilters: ["lang"],
          }),
        ],
      }),
    );

    expect(text).not.toContain("Sources:");
    const compactText = text.replace(/\s+/g, " ");
    expect(compactText).toContain(
      "- npm:express searched: symbols, docs; ignored filter (docs): fileIntent; ignored query feature (symbol): name",
    );
    expect(compactText).toContain(
      "- opaque-target searched: docs; incompatible filter (future-lane): lang",
    );
  });

  it("terminal target recovery renders one positive line per target family", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        sourceStatus: [
          source({
            targetLabel: "npm:express@4.18.2",
            codeIndexState: "NOT_FOUND",
          }),
          source({
            targetLabel: "github:owner/repo@main",
            indexingStatus: "UNRESOLVABLE",
            targetResolution: {
              freshness: "indexing",
              freshnessReason: "no_current_fallback",
              requested: { repoUrl: "https://github.com/owner/repo" },
              availableVersions: [],
              availableRefs: [],
            },
          }),
          source({
            source: "docs",
            targetLabel: "site:docs.example.com",
            codeIndexState: "UNRESOLVABLE",
          }),
          source({
            targetLabel: "opaque:target",
            indexingStatus: "NOT_FOUND",
          }),
        ],
      }),
    );

    expect(text).toContain(
      "Fix: verify registry coordinate/version; use its public repository for",
    );
    expect(text).toContain("repo-wide search.");
    expect(text).toContain("Fix: verify public repository/ref.");
    expect(text).toContain("Fix: verify site host/path.");
    expect(text).toContain("Fix: verify or replace target.");
    expect(text).not.toContain("Search again later");
    expect(text).not.toContain("searchRef");
    expect(text.match(/Fix:/g)).toHaveLength(4);

    const cliText = renderUnifiedSearchSuccess(
      completed([], {
        sourceStatus: [
          source({
            targetLabel: "npm:express@4.18.2",
            codeIndexState: "NOT_FOUND",
          }),
        ],
      }),
      { actionSyntax: "cli" },
    );
    expect(cliText).toContain(
      "Fix: verify registry coordinate/version; use its public repository for",
    );
    expect(cliText).toContain("repo-wide search.");
    expect(cliText).not.toContain("search_status");
  });

  it("terminal target recovery uses package guidance for a registry target with repo resolution", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        sourceStatus: [
          source({
            targetLabel: "npm:express@4.18.2",
            codeIndexState: "NOT_FOUND",
            targetResolution: {
              requested: { repoUrl: "https://github.com/expressjs/express" },
              availableVersions: [],
              availableRefs: [],
            },
            resultCount: 0,
          }),
        ],
      }),
    );

    expect(text).toContain(
      "Fix: verify registry coordinate/version; use its public repository for",
    );
    expect(text).not.toContain("Fix: verify public repository/ref.");
  });

  it("renders a canonical recovery target for a latest package display identity", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        sourceStatus: [
          source({
            targetLabel: "npm:express latest",
            requestedTarget: "npm:express latest",
            codeIndexState: "UNRESOLVABLE",
            targetResolution: {
              availableVersions: [{ version: "5.1.0", ref: "v5.1.0" }],
              availableRefs: [],
            },
            resultCount: 0,
          }),
        ],
      }),
    );

    expect(text).toBe(
      "No results found.\n\n" +
        "- npm:express latest\n" +
        "  package unresolved: code\n" +
        "  Try: npm:express@5.1.0",
    );
    expect(text).not.toContain("npm:express latest@5.1.0");
  });

  it("renders terminal peer recovery beside healthy hits without a global Next", () => {
    const text = renderUnifiedSearchSuccess(
      completed([codeHit({ target: "npm:express@4.18.2" })], {
        sourceStatus: [
          source({
            targetLabel: "npm:express@4.18.2",
            codeIndexState: "CURRENT",
            resultCount: 1,
          }),
          source({
            targetLabel: "npm:missing@1.0.0",
            codeIndexState: "NOT_FOUND",
            resultCount: 0,
          }),
        ],
      }),
    );

    expect(text).toContain("- npm:missing@1.0.0");
    expect(text).toContain("Fix: verify registry coordinate/version");
    expect(text).not.toContain("Next:");
  });

  it.each(["docs", "auto"] as const)(
    "uses a neutral docs label for contributor-less %s sources",
    (sourceName) => {
      const text = renderUnifiedSearchSuccess(
        completed([], {
          sourceStatus: [source({ source: sourceName, resultCount: 0 })],
        }),
      );

      expect(text).not.toContain("Sources:");
      expect(text.replace(/\s+/g, " ")).toContain(
        "- npm:express@4.18.2 searched: docs",
      );
      expect(text).not.toContain("repository docs");
    },
  );

  it("renders the supplied n8n active empty snapshot with one concise target block", () => {
    const text = renderUnifiedSearchSuccess(n8nActiveEmpty());

    expect(text).toBe(
      "No results available yet.\n\n" +
        "- npm:n8n -> 2.36.7\n" +
        "  indexing: code, repository docs; available: n8n.io docs (1,480 pages; capped);\n" +
        "  indexed: versions 2.26.9, 2.26.5, 2.23.2 (+2 more), refs HEAD, master\n\n" +
        'Follow-up:\n  search_status search_ref="fabUr1S3MEVeSgD93pMoSQ" wait_timeout_ms=30000',
    );
    expect(text).not.toContain("Do not repeat");
    expect(text).not.toContain("indexingRef");
    expect(text).not.toContain("freshnessReason");
    expect(text).not.toContain("Opaque evidence notice");
    expect(text.match(/indexing/g)).toHaveLength(1);
    expect(text.match(/available:/g)).toHaveLength(1);
    expect(text.match(/Follow-up:/g)).toHaveLength(1);
  });

  it("keeps one hit layout while rendering surface-native status commands", () => {
    const payload = n8nActiveEmpty();
    const mcp = renderUnifiedSearchSuccess(payload);
    const cli = renderUnifiedSearchSuccess(payload, { actionSyntax: "cli" });

    expect(cli).toContain(
      "githits search-status fabUr1S3MEVeSgD93pMoSQ --wait 30000",
    );
    expect(cli).not.toContain("search_status search_ref=");
    expect(
      cli.replace(
        "githits search-status fabUr1S3MEVeSgD93pMoSQ --wait 30000",
        "Next: <status-action>",
      ),
    ).toBe(
      mcp.replace(
        'search_status search_ref="fabUr1S3MEVeSgD93pMoSQ" wait_timeout_ms=30000',
        "Next: <status-action>",
      ),
    );

    const code = renderUnifiedSearchSuccess(completed([codeHit()]), {
      actionSyntax: "cli",
    });
    expect(code).toContain(
      "[1] cline/cline@v3.4.2 src/integrations/diff/strategies/multi-search-replace.ts:142-156 [repo code] -\n  applyEdit",
    );
    const mcpCode = renderUnifiedSearchSuccess(completed([codeHit()]));
    expect(code.split("\n\nRead:")[0]).toBe(mcpCode.split("\n\nRead:")[0]);
    expect(code).toContain("githits read ");
    expect(mcpCode).toContain("read target=");
    expect(code.split("\n\nRead:")[0]).not.toContain("  githits read ");
    expect(mcpCode.split("\n\nRead:")[0]).not.toContain("  read target=");
    const narrowCode = renderUnifiedSearchSuccess(completed([codeHit()]), {
      actionSyntax: "cli",
      width: 40,
    });
    expect(narrowCode.split("\n\nRead:")[0]).not.toContain("  githits read ");

    const repositoryCode = renderUnifiedSearchSuccess(
      completed([
        codeHit({
          target: "github:cline/cline@main",
          locator: {
            repoUrl: "https://github.com/cline/cline",
            gitRef: "main",
            filePath: "src/index.ts",
            startLine: 10,
            endLine: 20,
          },
          readTarget: {
            target: "github:cline/cline@main",
            path: "src/index.ts",
            startLine: 10,
            endLine: 20,
          },
        }),
      ]),
      { actionSyntax: "cli" },
    );
    expect(repositoryCode).toContain(
      "[1] github:cline/cline@main src/index.ts:10-20 [repo code] - applyEdit",
    );
    expect(repositoryCode.split("\n\nRead:")[0]).not.toContain(
      "  githits read ",
    );

    const docs = renderUnifiedSearchSuccess(completed([docsHit()]), {
      actionSyntax: "cli",
    });
    expect(docs).toContain(
      "[1] https://aider.chat/docs/more/edit-formats.html [docs page] aider-AI/aider -\n  Edit Formats",
    );
    expect(docs.split("\n\nRead:")[0]).not.toContain("  githits read ");
    expect(docs).not.toContain("--lines");
    const mcpDocs = renderUnifiedSearchSuccess(completed([docsHit()]));
    expect(mcpDocs.split("\n\nRead:")[0]).not.toContain("  read target=");
    expect(mcpDocs).not.toContain("start_line=");
    expect(mcpDocs).not.toContain("end_line=");

    const empty = renderUnifiedSearchSuccess(
      completed([], {
        query: { raw: "router", filters: { kind: "function" } },
        sourceStatus: [source({ codeIndexState: "CURRENT", resultCount: 0 })],
      }),
      { actionSyntax: "cli" },
    );
    expect(empty.replace(/\s+/g, " ")).toContain("use --source symbol");
    expect(empty).toContain("use githits grep");
    expect(empty).not.toContain('source="symbol"');
    expect(empty).not.toContain("code_grep");
  });

  it("omits a singular target for multiple active progress targets", () => {
    const text = renderUnifiedSearchSuccess(
      incomplete({
        progress: {
          status: "INDEXING",
          targetsReady: 0,
          targetsTotal: 2,
          elapsedMs: 100,
          targets: [
            { requested: "npm:one@1.0.0", freshness: "INDEXING" },
            { requested: "npm:two@2.0.0", freshness: "INDEXING" },
          ],
        },
      }),
    );

    expect(firstLine(text)).toBe("No results available yet.");
    expect(text).toContain(
      'search_status search_ref="ref_abc-123" wait_timeout_ms=30000',
    );
  });

  it("does not invent source details for a true progress-only response", () => {
    const text = renderUnifiedSearchSuccess(
      incomplete({
        progress: {
          status: "INDEXING",
          targetsReady: 0,
          targetsTotal: 1,
          elapsedMs: 100,
          targets: [
            {
              requested: "npm:n8n",
              resolvedRequested: "npm:n8n@2.36.7",
              freshness: "INDEXING",
              availableVersions: [{ version: "2.26.9", ref: "v2.26.9" }],
            },
          ],
        },
      }),
    );

    expect(firstLine(text)).toBe("No results available yet.");
    expect(text).not.toContain("Waiting:");
    expect(text).not.toContain("Searched:");
    expect(text).not.toContain("n8n.io");
    expect(text).toContain("indexed: versions 2.26.9");
    expect(text).toContain("versions 2.26.9");
    expect(text).toContain(
      'search_status search_ref="ref_abc-123" wait_timeout_ms=30000',
    );
  });

  it("does not invent a target state when progress omits freshness", () => {
    const text = renderUnifiedSearchSuccess(
      incomplete({
        progress: {
          status: "INDEXING",
          targetsReady: 0,
          targetsTotal: 1,
          elapsedMs: 100,
          targets: [{ requested: "npm:express" }],
        },
      }),
    );

    expect(text).toContain("- npm:express");
    expect(text).not.toContain("Status:");
  });

  it.each([
    ["CURRENT", "ready"],
    ["INDEXED", "ready"],
    ["PENDING", "pending"],
    ["INDEXING", "indexing"],
    ["PROVISIONAL", "provisional"],
  ] as const)(
    "renders explicit target freshness %s accurately",
    (freshness, detail) => {
      const text = renderUnifiedSearchSuccess(
        incomplete({
          progress: {
            status: "SEARCHING",
            targetsReady:
              freshness === "CURRENT" || freshness === "INDEXED" ? 1 : 0,
            targetsTotal: 1,
            elapsedMs: 100,
            targets: [{ requested: "npm:express@5.2.1", freshness }],
          },
        }),
      );

      expect(text).toContain(detail);
    },
  );

  it("keeps shared served snapshots in distinct requested target blocks", () => {
    const text = renderUnifiedSearchSuccess(
      incomplete({
        progress: {
          status: "INDEXING",
          targetsReady: 0,
          targetsTotal: 2,
          elapsedMs: 100,
          targets: [
            {
              requested: "npm:express@5.1.0",
              resolvedRequested: "npm:express@5.1.0",
              served: "npm:express@5.1.0",
            },
            {
              requested: "npm:express",
              resolvedRequested: "npm:express@5.2.1",
              served: "npm:express@5.1.0",
              freshness: "INDEXING",
            },
          ],
        },
      }),
    );

    expect(text).toContain("- npm:express@5.1.0");
    expect(text).toContain("- npm:express");
    expect(text.match(/^- npm:express/gm)).toHaveLength(2);
    expect(text).toContain(
      'search_status search_ref="ref_abc-123" wait_timeout_ms=30000',
    );
  });

  it("renders an initial progress-only parser warning once below the outcome", () => {
    const text = renderUnifiedSearchSuccess(
      incomplete({
        query: { raw: "router", warnings: ["unknown qualifier"] },
      }),
    );

    expect(firstLine(text)).toBe("No results available yet.");
    expect(text).toContain("Warnings:\n  - unknown qualifier");
    expect(text.match(/unknown qualifier/g)).toHaveLength(1);
    expect(text.indexOf("Warnings:")).toBeGreaterThan(0);
  });

  it("uses the scoped site URL before the site key for searched and available docs", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        sourceStatus: [
          source({
            source: "docs",
            targetLabel: "npm:example@1.0.0",
            contributors: [
              {
                kind: "DOCPACK",
                state: "SEARCHED",
                resultCount: 0,
                siteKey: "example.com",
                siteUrl: "https://example.com/reference",
              },
              {
                kind: "DOCPACK",
                state: "READY",
                resultCount: 0,
                siteKey: "example.com",
                siteUrl: "https://example.com/guide",
              },
            ],
          }),
        ],
      }),
    );

    expect(text).toContain("available: example.com/guide docs");
    expect(text).not.toContain("not searched");
    expect(text).not.toContain("for npm:example@1.0.0");
  });

  it("renders site suggestions once without selecting them during active polling", () => {
    const sourceStatus = [
      source({
        source: "docs",
        targetLabel: "site:example.com",
        suggestedSiteTargets: ["site:docs.example.com", "site:api.example.com"],
        suggestedSiteTargetsTruncated: true,
      }),
    ];
    const text = renderUnifiedSearchSuccess(
      incomplete({ partialResults: false, sourceStatus }),
    );

    expect(text.replace(/\s+/g, " ")).toContain(
      "available: site:docs.example.com, site:api.example.com, +more",
    );
    expect(text).toContain(
      'search_status search_ref="ref_abc-123" wait_timeout_ms=30000',
    );
    expect(text).not.toContain("Next: retry one suggested site target");
    expect(text.match(/available:/g)).toHaveLength(1);
  });

  it("does not suffix deduplicated site suggestions with a target", () => {
    const sourceStatus = [
      source({
        source: "docs",
        targetLabel: "site:example.com",
        suggestedSiteTargets: ["site:docs.example.com"],
      }),
      source({
        source: "docs",
        targetLabel: "site:example.com",
        suggestedSiteTargets: ["site:docs.example.com"],
      }),
    ];
    const text = renderUnifiedSearchSuccess(
      incomplete({ partialResults: false, sourceStatus }),
    );

    expect(text).toContain("available: site:docs.example.com");
    expect(text).not.toContain("available: site:example.com");
  });

  it("renders site retry guidance for completed and terminal site recovery", () => {
    const sourceStatus = [
      source({
        source: "docs",
        targetLabel: "site:example.com",
        suggestedSiteTargets: ["site:docs.example.com"],
        suggestedSiteTargetsTruncated: false,
      }),
    ];
    const completedText = renderUnifiedSearchSuccess(
      completed([], { sourceStatus }),
    );
    expect(completedText).toContain("Try: site:docs.example.com");
    expect(completedText).not.toContain("search_status");

    const terminalText = renderUnifiedSearchSuccess(
      incomplete({
        partialResults: false,
        sourceStatus,
        progress: {
          status: "DEFERRED",
          targetsReady: 0,
          targetsTotal: 1,
          elapsedMs: 60_000,
        },
      }),
    );
    expect(terminalText).toContain("Try: site:docs.example.com");
    expect(terminalText).not.toContain("search_status");
  });

  it("disambiguates multi-target readiness and preserves docs provenance", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        sourceStatus: [
          source({
            source: "code",
            targetLabel: "npm:one@1.0.0",
            codeIndexState: "INDEXING",
          }),
          source({
            source: "code",
            targetLabel: "npm:two@2.0.0",
            codeIndexState: "INDEXING",
          }),
          source({
            source: "docs",
            targetLabel: "npm:one@1.0.0",
            contributors: [
              {
                kind: "REPOSITORY_DOCS",
                state: "SEARCHED",
                resultCount: 1,
                repositoryUrl: "https://github.com/one/repo",
                commitSha: "commit-one",
              },
              {
                kind: "DOCPACK",
                state: "SEARCHED",
                resultCount: 1,
                siteKey: "docs.one.example",
              },
            ],
          }),
          source({
            source: "docs",
            targetLabel: "npm:two@2.0.0",
            contributors: [
              {
                kind: "REPOSITORY_DOCS",
                state: "SEARCHED",
                resultCount: 1,
                repositoryUrl: "https://github.com/two/repo",
                commitSha: "commit-two",
              },
              {
                kind: "DOCPACK",
                state: "SEARCHED",
                resultCount: 1,
                siteKey: "docs.two.example",
              },
            ],
          }),
        ],
      }),
    );

    expect(firstLine(text)).toBe("No results found.");
    expect(text).not.toContain("Sources:");
    const compactText = text.replace(/\s+/g, " ");
    expect(compactText).toContain(
      "- npm:one@1.0.0 searched: repository docs, docs.one.example docs; indexing at last check: code",
    );
    expect(compactText).toContain(
      "- npm:two@2.0.0 searched: repository docs, docs.two.example docs; indexing at last check: code",
    );
  });

  it("does not repeat a standalone site target in its readiness identity", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        sourceStatus: [
          source({
            source: "code",
            targetLabel: "npm:one@1.0.0",
            codeIndexState: "INDEXING",
          }),
          source({
            source: "docs",
            targetLabel: "site:docs.one.example",
            targetResolution: {
              requested: { site: "site:docs.one.example" },
              served: { site: "site:docs.one.example" },
              freshness: "current",
              availableVersions: [],
              availableRefs: [],
            },
          }),
        ],
      }),
    );

    expect(text).not.toContain("Sources:");
    expect(text.replace(/\s+/g, " ")).toContain(
      "- npm:one@1.0.0 indexing at last check: code",
    );
    expect(text.replace(/\s+/g, " ")).toContain(
      "- site:docs.one.example searched: site:docs.one.example docs",
    );
    expect(text).not.toContain("for site:");
  });

  it("does not repeat exact identities for unavailable code or available sites", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        sourceStatus: [
          source({
            targetLabel: "npm:one@1.0.0",
            codeIndexState: "MISSING",
          }),
          source({
            targetLabel: "npm:two@2.0.0",
            codeIndexState: "CURRENT",
          }),
          source({
            source: "docs",
            targetLabel: "site:docs.one.example",
            contributors: [
              {
                kind: "DOCPACK",
                state: "READY",
                resultCount: 0,
                siteKey: "site:docs.one.example",
              },
            ],
          }),
        ],
      }),
    );

    expect(text).toContain("- npm:one@1.0.0\n  unavailable: code");
    expect(text).not.toContain(
      "unavailable: code (npm:one@1.0.0) for npm:one@1.0.0",
    );
    expect(text).not.toContain("Sources:");
    expect(text.replace(/\s+/g, " ")).toContain(
      "- npm:two@2.0.0 searched: code",
    );
    expect(text).toContain(
      "- site:docs.one.example\n  available: site:docs.one.example docs",
    );
    expect(text).not.toContain("for site:");
  });

  it("keeps terminal lane reasons bare beside searched evidence and rewrites once", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        sourceStatus: [
          source({ source: "code", codeIndexState: "CURRENT" }),
          source({ source: "symbol", codeIndexState: "NOT_FOUND" }),
        ],
      }),
    );

    expect(text).toContain("not found: symbols");
    expect(text).not.toContain("Fix:");
    expect(text).toContain(
      'Try: shorten or broaden query; use source="symbol"; use grep.',
    );
  });

  it("keeps a bare terminal reason and rerun action for terminal mixed lanes", () => {
    const text = renderUnifiedSearchSuccess(
      incomplete({
        partialResults: false,
        progress: {
          status: "FAILED",
          targetsReady: 0,
          targetsTotal: 1,
          elapsedMs: 60_000,
        },
        sourceStatus: [
          source({
            source: "code",
            codeIndexState: "CURRENT",
            resultCount: 0,
          }),
          source({
            source: "symbol",
            codeIndexState: "NOT_FOUND",
            resultCount: 0,
          }),
        ],
      }),
    );

    expect(text).toBe(
      "No results found.\nSearch failed.\n\n" +
        "- npm:express@4.18.2\n" +
        "  searched: code; not found: symbols\n\n" +
        "Follow-up:\n  Search again later.",
    );
  });

  it("prefers rerun when a completed-empty peer target is still indexing", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        sourceStatus: [
          source({
            targetLabel: "npm:one@1.0.0",
            source: "code",
            codeIndexState: "CURRENT",
            resultCount: 0,
          }),
          source({
            targetLabel: "npm:one@1.0.0",
            source: "symbol",
            codeIndexState: "UNRESOLVABLE",
            resultCount: 0,
          }),
          source({
            targetLabel: "npm:two@2.0.0",
            source: "code",
            codeIndexState: "INDEXING",
            resultCount: 0,
          }),
        ],
      }),
      { width: 200 },
    );

    expect(text).toBe(
      "No results found.\n\n" +
        "- npm:one@1.0.0\n" +
        "  searched: code; unresolved: symbols\n\n" +
        "- npm:two@2.0.0\n" +
        "  indexing at last check: code\n\n" +
        "Follow-up:\n  Repeat the search for targets still preparing, with wait_timeout_ms=30000.",
    );
  });

  it("keeps terminal alternatives informational beside a bare lane reason", () => {
    const text = renderUnifiedSearchSuccess(
      incomplete({
        partialResults: false,
        progress: {
          status: "FAILED",
          targetsReady: 0,
          targetsTotal: 1,
          elapsedMs: 60_000,
        },
        sourceStatus: [
          source({
            source: "code",
            codeIndexState: "CURRENT",
            resultCount: 0,
          }),
          source({
            source: "symbol",
            codeIndexState: "UNRESOLVABLE",
            targetResolution: {
              availableVersions: [{ version: "4.17.0", ref: "v4.17.0" }],
              availableRefs: [],
            },
            resultCount: 0,
          }),
        ],
      }),
    );

    expect(text).toBe(
      "No results found.\nSearch failed.\n\n" +
        "- npm:express@4.18.2\n" +
        "  searched: code; unresolved: symbols; indexed: versions 4.17.0\n\n" +
        "Follow-up:\n  Search again later.",
    );
  });

  it("omits a singular outcome target when hits span multiple targets", () => {
    const text = renderUnifiedSearchSuccess(
      completed([
        codeHit({ target: "npm:one@1.0.0" }),
        codeHit({ target: "npm:two@2.0.0" }),
      ]),
    );

    expect(firstLine(text)).toBe("Found 2 code results.");
    expect(firstLine(text)).not.toContain(" from ");
  });

  it.each([
    ["PENDING", "Search is preparing requested sources."],
    ["INDEXING", "Requested sources are still indexing."],
    ["SEARCHING", "Search is still running."],
  ] as const)(
    "keeps %s lifecycle distinct without a snapshot",
    (status, label) => {
      const text = renderUnifiedSearchSuccess(
        incomplete({
          progress: {
            status,
            targetsReady: 0,
            targetsTotal: 1,
            elapsedMs: 20,
          },
        }),
      );
      expect(firstLine(text)).toBe("No results available yet.");
      expect(text).toContain(label);
    },
  );

  it.each([
    [false, "Found 1"],
    [true, "Found 1 code result."],
  ] as const)(
    "keeps outcome counts independent of backend partial truth: %s",
    (partial, label) => {
      const text = renderUnifiedSearchSuccess(
        incomplete({
          partialResults: partial,
          results: [codeHit()],
          progress: {
            status: "INDEXING",
            targetsReady: 1,
            targetsTotal: 1,
            elapsedMs: 20,
          },
        }),
      );
      expect(firstLine(text)).toContain(label);
      expect(firstLine(text)).not.toContain("final");
    },
  );

  it.each(["DEFERRED", "TIMEOUT", "FAILED"] as const)(
    "renders terminal %s exactly once and never polls",
    (status) => {
      const text = renderUnifiedSearchSuccess(
        incomplete({
          progress: {
            status,
            targetsReady: 0,
            targetsTotal: 1,
            elapsedMs: 60_000,
          },
        }),
      );
      expect(firstLine(text)).toBe("No results available.");
      expect(text).toContain("Search again later.");
      expect(text).not.toContain("Do not poll");
      expect(text).not.toContain("search_status");
    },
  );

  it("keeps an unknown lifecycle raw and conservative", () => {
    const text = renderUnifiedSearchSuccess(
      incomplete({
        progress: {
          status: "FUTURE_SESSION_STATE",
          targetsReady: 1,
          targetsTotal: 2,
          elapsedMs: 60_000,
        },
      }),
    );
    expect(firstLine(text)).toBe("No results available.");
    expect(text).toContain("Search again later.");
    expect(text).not.toContain("Do not poll");
    expect(text).not.toContain("search_status");
    expect(text).not.toContain("FUTURE_SESSION_STATE");
  });

  it("renders stale and provisional evidence as trust limits without raw diagnostics", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        sourceStatus: [
          source({
            targetLabel: "npm:express@5.2.1",
            requestedTarget: "npm:express latest",
            freshTarget: "npm:express@5.2.1",
            servedTarget: "npm:express@5.1.0",
            codeIndexState: "PROVISIONAL",
            targetResolution: {
              freshness: "fallback_recent",
              freshnessReason: "exact_provisional",
              indexingRef: "idx-hidden",
              availableVersions: [],
              availableRefs: [],
            },
          }),
        ],
      }),
    );
    expect(text).not.toContain("Sources:");
    expect(text.replace(/\s+/g, " ")).toContain(
      "- npm:express latest using: 5.1.0 while 5.2.1 indexes; searched: code (provisional)",
    );
    expect(text).toContain("provisional");
    expect(text).not.toContain("Evidence:");
    expect(text).not.toContain("idx-hidden");
    expect(text).not.toContain("exact_provisional");
    expect(text).not.toContain("shorten or broaden query");
  });

  it("deduplicates stale evidence for the same served target", () => {
    const text = renderUnifiedSearchSuccess(
      completed(
        [
          codeHit({
            target: "npm:express@5.1.0",
            requestedTarget: "npm:express latest",
            freshTarget: "npm:express@5.2.1",
            servedTarget: "npm:express@5.1.0",
            freshness: "STALE",
          }),
        ],
        {
          sourceStatus: [
            source({
              targetLabel: "npm:express@5.1.0",
              requestedTarget: "npm:express latest",
              freshTarget: "npm:express@5.2.1",
              servedTarget: "npm:express@5.1.0",
              codeIndexState: "STALE",
            }),
          ],
        },
      ),
    );

    expect(firstLine(text)).toBe("Found 1 code result.");
    expect(text).toContain("requested: npm:express latest");
    expect(text.match(/older snapshot/g)).toHaveLength(1);
    expect(text).toContain(
      "Requested: npm:express@5.2.1 (indexing at last check)",
    );
  });

  it("treats indexing hit freshness as stale served evidence", () => {
    const text = renderUnifiedSearchSuccess(
      completed([
        codeHit({
          target: "npm:express@5.1.0",
          requestedTarget: "npm:express latest",
          freshTarget: "npm:express@5.2.1",
          servedTarget: "npm:express@5.1.0",
          freshness: "INDEXING",
        }),
      ]),
    );

    expect(firstLine(text)).toBe("Found 1 code result.");
    expect(text).toContain("- npm:express latest");
    expect(text.match(/using:/g)).toHaveLength(1);
    expect(text).toContain("using: 5.1.0 while 5.2.1 indexes");
  });

  it("shows a served older version from progress-only stale identity", () => {
    const text = renderUnifiedSearchSuccess(
      incomplete({
        progress: {
          status: "INDEXING",
          targetsReady: 0,
          targetsTotal: 1,
          elapsedMs: 20,
          targets: [
            {
              requested: "npm:express latest",
              resolvedRequested: "npm:express@5.2.1",
              served: "npm:express@5.1.0",
              freshness: "INDEXING",
            },
          ],
        },
      }),
    );

    expect(text).toContain("- npm:express latest");
    expect(text.match(/using:/g)).toHaveLength(1);
    expect(text).toContain("using: 5.1.0 while 5.2.1 indexes");
    expect(text).not.toContain("(using");
  });

  it("keeps a stale served version in detail when no fresh target exists", () => {
    const text = renderUnifiedSearchSuccess(
      incomplete({
        progress: {
          status: "INDEXING",
          targetsReady: 0,
          targetsTotal: 1,
          elapsedMs: 20,
          targets: [
            {
              requested: "npm:express latest",
              served: "npm:express@5.1.0",
              freshness: "INDEXING",
            },
          ],
        },
      }),
    );

    expect(text).toContain(
      "- npm:express latest\n  using: 5.1.0 (older snapshot)",
    );
    expect(text).not.toContain("- npm:express latest -> 5.1.0");
  });

  it("uses the searched package context for a lone docpack outcome", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        sourceStatus: [
          source({
            source: "docs",
            targetLabel: "npm:express@5.2.1",
            contributors: [
              {
                kind: "DOCPACK",
                state: "SEARCHED",
                resultCount: 0,
                siteKey: "expressjs.com",
                siteUrl: "https://expressjs.com/docs",
              },
            ],
          }),
        ],
      }),
    );

    expect(firstLine(text)).toBe("No results found.");
  });

  it.each([
    [
      "github:expressjs/express@main",
      "github:expressjs/express@main",
      "npm:express@5.2.1",
      "npm:express@5.1.0",
    ],
    [
      "npm:express@5.2.1",
      "npm:express latest",
      "npm:express@5.2.1",
      "npm:express@5.1.0",
    ],
  ] as const)(
    "uses the served package for a requested %s source",
    (targetLabel, requestedTarget, freshTarget, servedTarget) => {
      const text = renderUnifiedSearchSuccess(
        completed([], {
          sourceStatus: [
            source({
              targetLabel,
              requestedTarget,
              freshTarget,
              servedTarget,
              codeIndexState: "INDEXING",
            }),
          ],
        }),
      );

      expect(firstLine(text)).toBe("No results found.");
      expect(firstLine(text)).not.toContain(targetLabel);
      expect(firstLine(text)).not.toContain(freshTarget);
    },
  );

  it("requires a new search after completed mutable evidence", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        searchRef: "search-ref-evidence",
        evidenceNotice: "Opaque backend prose must not be copied.",
      }),
    );
    expect(firstLine(text)).toBe("No results found.");
    expect(text).toContain("Search again later.");
    expect(text).not.toContain("Opaque backend prose");
    expect(text).not.toContain("Evidence may change.");
    expect(text).not.toContain("Do not repeat");
  });

  it("uses completed mutable hits now and requires a new search for updates", () => {
    const text = renderUnifiedSearchSuccess(
      completed([codeHit()], {
        searchRef: "search-ref-results",
        evidenceNotice: "Opaque backend prose must not be copied.",
      }),
    );
    expect(firstLine(text)).toContain("Found 1");
    expect(text).toContain("For updated results, search again.");
    const lines = text.split("\n");
    const actionLine = lines.findIndex(
      (line) => line === "Read:" || line === "Follow-up:",
    );
    expect(actionLine).toBeGreaterThan(0);
    expect(lines[actionLine - 1]).toBe("");
    expect(text).toContain("applyEdit");
    expect(text).toContain("Source not shown.");
    expect(text).not.toContain("Evidence may change.");
    expect(text).not.toContain("Do not repeat");
  });

  it("prints query and structured constraint warnings once below the outcome", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        query: {
          raw: "router kind:function",
          warnings: ["kind was ignored by the selected source"],
        },
        warnings: ["duplicated promoted warning must not render"],
        sourceStatus: [
          source({
            incompatibleQueryFeatures: ["kind"],
            ignoredFilters: ["category"],
          }),
        ],
      }),
    );
    expect(firstLine(text)).toBe("No results found.");
    expect(text).toContain("Warnings:");
    expect(text).toContain("kind was ignored by the selected source");
    expect(text.replace(/\s+/g, " ")).toContain(
      "incompatible query feature (code): kind",
    );
    expect(text).toContain("ignored filter (code): category");
    expect(text).not.toContain("duplicated promoted warning");
    expect(text.match(/Warnings:/g)).toHaveLength(1);
  });

  it("uses only the standalone-site query pivot", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        query: { raw: "middleware", sources: ["docs"] },
        sourceStatus: [
          source({
            source: "docs",
            targetLabel: "site:expressjs.com",
            targetResolution: {
              requested: { site: "site:expressjs.com" },
              served: { site: "site:expressjs.com" },
              freshness: "current",
              availableVersions: [],
              availableRefs: [],
            },
          }),
        ],
      }),
    );
    expect(text).toContain("shorten or broaden site query");
    expect(text).not.toContain('source="symbol"');
    expect(text).not.toContain("code_grep");
  });

  it("prefers an indexed alternative while indexing instead of query rewrites", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        sourceStatus: [
          source({
            targetLabel: "npm:express@5.2.1",
            indexingStatus: "INDEXING",
            targetResolution: {
              freshness: "indexing",
              availableVersions: [{ version: "5.1.0", ref: "v5.1.0" }],
              availableRefs: [],
            },
          }),
        ],
      }),
    );
    expect(text).toContain("Try: npm:express@5.1.0");
    expect(text).not.toContain("shorten or broaden query");
    expect(text).not.toContain("code_grep");
  });

  it("only includes applicable filter and symbol/grep pivots", () => {
    const filtered = renderUnifiedSearchSuccess(
      completed([], {
        query: { raw: "router", filters: { kind: "function" } },
      }),
    );
    expect(filtered).toContain("remove restrictive filters");
    expect(filtered).toContain('source="symbol"');
    expect(filtered).toContain("use grep");

    const symbol = renderUnifiedSearchSuccess(
      completed([], { query: { raw: "Router", sources: ["symbol"] } }),
    );
    expect(symbol).not.toContain('source="symbol"');
    expect(symbol).toContain("use grep");
  });

  it("bounds alternatives and preserves pagination and result ordering", () => {
    const payload = completed([codeHit(), docsHit()], {
      hasMore: true,
      nextOffset: 10,
      sourceStatus: [
        source({
          targetLabel: "npm:express",
          targetResolution: {
            availableVersions: [
              { version: "5.2.1", ref: "v5.2.1" },
              { version: "5.2.0", ref: "v5.2.0" },
              { version: "5.1.0", ref: "v5.1.0" },
              { version: "5.0.0", ref: "v5.0.0" },
            ],
            availableRefs: [
              { ref: "HEAD" },
              { ref: "main" },
              { ref: "next" },
              { ref: "dev" },
            ],
          },
        }),
      ],
    });
    const text = renderUnifiedSearchSuccess(payload);
    const cliText = renderUnifiedSearchSuccess(payload, {
      actionSyntax: "cli",
    });
    expect(text).toContain(
      "[1] cline/cline@v3.4.2 src/integrations/diff/strategies/multi-search-replace.ts:142-156 [repo code] -\n  applyEdit",
    );
    expect(text).toContain(
      "[2] https://aider.chat/docs/more/edit-formats.html [docs page] aider-AI/aider -\n  Edit Formats",
    );
    expect(text).toContain(
      "indexed: versions 5.2.1, 5.2.0, 5.1.0 (+1 more), refs HEAD, main,",
    );
    expect(text).toContain("offset=10");
    expect(cliText).toContain("--offset 10");
    expect(cliText).not.toContain("More hits available");
    expect(text).not.toContain("v5.0.0");
    expect(text).not.toContain("dev");
  });

  it("uses the presentation pagination flag as the rendering authority", () => {
    const payload = completed([], { hasMore: true, nextOffset: 10 });
    const presentation = projectUnifiedSearchPresentation(payload);
    const text = renderUnifiedSearchPresentationText(presentation, {
      results: payload.results,
      nextOffset: payload.nextOffset,
    });

    expect(presentation.hasMore).toBe(true);
    expect(text).toContain("No results on this page.");
  });

  it("keeps pagination independent of active and terminal outcomes", () => {
    const active = renderUnifiedSearchSuccess(
      incomplete({
        partialResults: false,
        hasMore: true,
        nextOffset: 10,
        results: [codeHit()],
      }),
    );
    const terminal = renderUnifiedSearchSuccess(
      incomplete({
        partialResults: false,
        completed: false,
        hasMore: true,
        nextOffset: 10,
        results: [codeHit()],
        progress: {
          status: "DEFERRED",
          targetsReady: 0,
          targetsTotal: 1,
          elapsedMs: 1,
        },
      }),
    );

    expect(active).toContain("\nMore results:\n");
    expect(active).toContain("offset=10");
    expect(firstLine(active)).not.toContain("offset");
    expect(terminal).toContain("offset=10");
    expect(firstLine(terminal)).not.toContain("offset");
  });

  it("wraps bounded summaries without splitting exact tokens", () => {
    const targetOne = "npm:one-long-package@1.0.0";
    const targetTwo = "npm:two-long-package@2.0.0";
    const suggestions = [
      "site:docs.example.com/guide/one",
      "site:docs.example.com/guide/two",
      "site:docs.example.com/guide/three",
    ];
    const longRef = `refs/${"x".repeat(90)}`;
    const text = renderUnifiedSearchSuccess(
      completed([], {
        sourceStatus: [
          source({
            targetLabel: targetOne,
            codeIndexState: "INDEXING",
            targetResolution: {
              availableVersions: [{ version: "1.0.0", ref: "v1.0.0" }],
              availableRefs: [{ ref: longRef }],
            },
          }),
          source({
            targetLabel: targetTwo,
            codeIndexState: "INDEXING",
            targetResolution: {
              availableVersions: [{ version: "2.0.0", ref: "v2.0.0" }],
              availableRefs: [{ ref: "main" }],
            },
          }),
          source({
            source: "docs",
            targetLabel: "site:docs.example.com",
            suggestedSiteTargets: suggestions,
            suggestedSiteTargetsTruncated: true,
          }),
        ],
      }),
    );

    const lines = text.split("\n");
    const summaryLines = lines.filter((line) =>
      /^( {2})?(indexing|searched|available|indexed)/.test(line),
    );
    expect(summaryLines.length).toBeGreaterThanOrEqual(2);
    expect(text).not.toContain("Sources:");
    expect(summaryLines.every((line) => line.length <= 80)).toBe(true);
    expect(text).toContain(targetOne);
    expect(text).toContain(targetTwo);
    expect(text).not.toContain(longRef);
    expect(text).toContain("Try: npm:one-long-package@1.0.0");

    expect(lines.every((line) => line.length <= 80)).toBe(true);
  });

  it("wraps target details at the caller-supplied full output width", () => {
    const narrow = renderUnifiedSearchSuccess(n8nActiveEmpty(), { width: 60 });
    const wide = renderUnifiedSearchSuccess(n8nActiveEmpty(), { width: 140 });
    const detailLines = (text: string) =>
      text.split("\n").filter((line) => line.startsWith("  "));

    expect(detailLines(narrow).length).toBeGreaterThan(
      detailLines(wide).length,
    );
    expect(
      detailLines(narrow)
        .filter((line) => !line.trimStart().startsWith("search_status "))
        .every((line) => line.length <= 60),
    ).toBe(true);
    expect(detailLines(wide).every((line) => line.length <= 140)).toBe(true);
    expect(wide).toContain(
      "n8n.io docs (1,480 pages; capped); indexed: versions",
    );
  });

  it("shows capped searched coverage without repeating the trust limit", () => {
    const text = renderUnifiedSearchSuccess(
      completed([], {
        sourceStatus: [
          source({
            source: "docs",
            targetLabel: "site:docs.example.com",
            contributors: [
              {
                kind: "DOCPACK",
                state: "SEARCHED",
                freshness: "CURRENT",
                resultCount: 0,
                siteKey: "docs.example.com",
                siteUrl: "https://docs.example.com",
                coverage: {
                  coverageState: "PARTIAL",
                  pagesCrawled: 120,
                },
              },
            ],
          }),
        ],
      }),
    );
    expect(text).not.toContain("Sources:");
    expect(text.replace(/\s+/g, " ")).toContain(
      "- site:docs.example.com searched: docs.example.com docs (120 pages; partial)",
    );
    expect(text.match(/120 pages/g)).toHaveLength(1);
  });

  it("wraps long documentation previews", () => {
    const text = renderUnifiedSearchSuccess(
      completed([
        docsHit({
          documentationPreview: {
            text: "This preview is intentionally long enough to force wrapping across multiple lines without using a non-ASCII separator.",
            highlights: [],
          },
        }),
      ]),
    );
    for (const line of text.split("\n")) {
      if (
        !line.startsWith("[") &&
        !line.trimStart().startsWith("read target=")
      ) {
        expect(line.length).toBeLessThanOrEqual(82);
      }
    }
  });

  it("retains source comment markers on wrapped continuation lines", () => {
    const text = renderUnifiedSearchSuccess(
      completed([
        docsHit({
          documentationPreview: {
            text: '/// The library calls this method when a log handler must emit a log message.\n/// <code lang="cs" source="Documentation/SerializationTests.cs" region="SerializeObject" />',
            highlights: [],
          },
        }),
      ]),
      { width: 48 },
    );
    const wrappedCommentLines = text
      .split("\n")
      .filter((line) =>
        /library|handler|message|<code|source=|region=/.test(line),
      );

    expect(wrappedCommentLines.length).toBeGreaterThan(2);
    expect(wrappedCommentLines.every((line) => line.startsWith("  /// "))).toBe(
      true,
    );
  });

  it("does not split unbreakable preview tokens", () => {
    const token = `https://example.com/${"segment".repeat(20)}`;
    const text = renderUnifiedSearchSuccess(
      completed([
        docsHit({
          documentationPreview: {
            text: `Reference ${token} after`,
            highlights: [],
          },
        }),
      ]),
      { width: 40 },
    );

    expect(text).toContain(`  ${token}`);
  });
});

describe("renderUnifiedSearchError", () => {
  it("renders readable indexing evidence without exposing progress scaffolding", () => {
    const error: UnifiedSearchErrorPayload = {
      error: "Target is indexing.",
      code: "INDEXING",
      retryable: true,
      details: { indexingRef: "ref_xyz" },
    };
    const text = renderUnifiedSearchError(error);
    expect(text).toContain("Source is being indexed.");
    expect(text).toContain("no estimate available");
    expect(text).not.toContain("ref_xyz");
    expect(error.details?.indexingRef).toBe("ref_xyz");
  });

  it("leads with the concrete error message", () => {
    const error: UnifiedSearchErrorPayload = {
      error: "Bad request.",
      code: "INVALID_ARGUMENT",
    };
    expect(renderUnifiedSearchError(error)).toBe("Bad request.");
  });

  it("renders indexed alternatives as readable text", () => {
    const error: UnifiedSearchErrorPayload = {
      error: "Indexing.",
      code: "INDEXING",
      details: {
        availableVersions: [{ version: "4.21.0", ref: "v4.21.0" }],
      },
    };
    expect(renderUnifiedSearchError(error)).toContain(
      "Indexed alternatives: versions/refs 4.21.0",
    );
  });
});

describe("search preparation sections", () => {
  it.each(["PENDING", "INDEXING", "SEARCHING"] as const)(
    "retains %s lifecycle and readable snapshot beside multiple pending scopes",
    (status) => {
      const estimates = [
        {
          kind: "REPOSITORY" as const,
          targets: ["npm:express@1.0.3"],
          estimate: { lowerSeconds: 33, upperSeconds: 85, elapsedSeconds: 4 },
        },
        {
          kind: "DOCUMENTATION" as const,
          targets: ["site:expressjs.com"],
          unavailableReason: "UNSUPPORTED_WORK" as const,
        },
      ];
      const text = renderUnifiedSearchSuccess(
        incomplete({
          partialResults: false,
          progress: {
            status,
            targetsReady: 1,
            targetsTotal: 2,
            elapsedMs: 20,
            indexingEstimates: estimates,
          },
          results: [codeHit()],
        }),
        { width: 60 },
      );
      expect(text.split("\n")[0]).toMatch(/^Found 1 .* result\.$/);
      expect(text).toContain("\n\nPreparing:\n  - ");
      const section = text.split("Preparing:\n")[1]!.split("\n\n")[0]!;
      const lines = section.split("\n");
      expect(lines.filter((line) => line.startsWith("  - "))).toHaveLength(2);
      expect(lines.some((line) => line.startsWith("    "))).toBe(true);
      expect(lines.every((line) => line.length <= 60)).toBe(true);
      expect(section).toContain("indexing");
      expect(section).toContain("preparing documentation");
      expect(text).toContain("Found 1");
      expect(text).toContain("search_status");
      expect(text).not.toContain("remaining ETA");
    },
  );
});

describe("concise search outcome and footer contract", () => {
  it("counts result kinds once and orders native read, pagination and wait actions", () => {
    const payload = incomplete({
      partialResults: true,
      results: [codeHit(), codeHit(), docsHit()],
      hasMore: true,
      nextOffset: 17,
    });
    const before = structuredClone(payload);
    for (const actionSyntax of ["mcp", "cli"] as const) {
      const text = renderUnifiedSearchSuccess(payload, { actionSyntax });
      expect(firstLine(text)).toBe(
        "Found 2 code results and 1 documentation result.",
      );
      expect(text.indexOf("\nRead:")).toBeLessThan(
        text.indexOf("\nMore results:"),
      );
      expect(text.indexOf("\nMore results:")).toBeLessThan(
        text.indexOf("\nFollow-up:"),
      );
      expect(text).toContain(
        actionSyntax === "mcp" ? "offset=17" : "--offset 17",
      );
      expect(text).toContain("\nRead:\n");
      expect(text).toContain("For newer results");
      expect(firstLine(text)).not.toMatch(/\||partial|ready|offset/);
    }
    expect(payload).toEqual(before);
  });
  it.each([false, true])(
    "explains completed partial snapshots without guessing a cause: %s",
    (hasHit) => {
      const results = hasHit ? [docsHit()] : [];
      const text = renderUnifiedSearchSuccess(
        completed(results, { partialResults: true }),
      );
      expect(text).toContain("These results do not cover the full request.");
      expect(text).not.toContain("indexing");
      expect(text).not.toContain("search_status");
    },
  );
  it("does not invent an offset when the backend omitted it", () => {
    const text = renderUnifiedSearchSuccess(
      completed([docsHit()], { hasMore: true, nextOffset: undefined }),
    );
    expect(text).toContain(
      "More results are available; repeat the original search.",
    );
    expect(text).not.toContain("offset=");
    expect(text).not.toContain("search_status");
  });
  it("keeps healthy results brief and offers a concrete read", () => {
    const text = renderUnifiedSearchSuccess(completed([docsHit()]));
    expect(firstLine(text)).toBe("Found 1 documentation result.");
    expect(text).toContain("\nRead:\n  read target=");
    expect(text).not.toContain("Use these results now");
    expect(text).not.toContain("Follow-up:");
  });
});
