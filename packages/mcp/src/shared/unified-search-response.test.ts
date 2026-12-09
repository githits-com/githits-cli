import { describe, expect, it } from "bun:test";
import {
  CodeNavigationIndexingError,
  CodeNavigationRefNotFoundError,
  CodeNavigationTargetNotFoundError,
  type ContentSafety,
  type UnifiedSearchHit,
  type UnifiedSearchOutcome,
  type UnifiedSearchParams,
  type UnifiedSearchRepositoryEvidence,
} from "@githits/core-internal";
import { defaultUnifiedSearchOutcome } from "../services/test-helpers.js";
import { buildUnifiedSearchParams } from "./unified-search-request.js";
import {
  buildSourceStatusWarnings,
  buildUnifiedSearchStatusPayload as buildStatusPresentation,
  buildUnifiedSearchSuccessPayload as buildSuccessPresentation,
  buildUnifiedSearchErrorPayload,
  projectUnifiedSearchStatusPayload,
  projectUnifiedSearchSuccessPayload,
  type UnifiedSearchCompletedPresentation,
  type UnifiedSearchIncompletePresentation,
  type UnifiedSearchStatusResultPresentation,
} from "./unified-search-response.js";

function buildUnifiedSearchSuccessPayload(
  ...args: Parameters<typeof buildSuccessPresentation>
) {
  return projectUnifiedSearchSuccessPayload(buildSuccessPresentation(...args));
}
function buildUnifiedSearchStatusPayload(
  ...args: Parameters<typeof buildStatusPresentation>
) {
  return projectUnifiedSearchStatusPayload(buildStatusPresentation(...args));
}

function completedOutcomeWithHits(
  hits: UnifiedSearchHit[],
): UnifiedSearchOutcome {
  if (defaultUnifiedSearchOutcome.state !== "completed") {
    throw new Error("expected completed outcome fixture");
  }
  return {
    ...defaultUnifiedSearchOutcome,
    result: {
      ...defaultUnifiedSearchOutcome.result,
      results: hits,
      page: {
        ...defaultUnifiedSearchOutcome.result.page,
        returned: hits.length,
      },
    },
  };
}

function structuralSearchJsonHits(): UnifiedSearchHit[] {
  const preferredRead = {
    targetLabel: "owner/repo@v1.2.3",
    registry: null,
    packageName: null,
    version: null,
    repoUrl: "https://github.com/owner/repo",
    gitRef: "853a80d0000000000000000000000000000000000",
    commitSha: "853a80d0000000000000000000000000000000000",
    requestedRef: null,
    filePath: "src/example.ts",
    repositoryFilePath: "src/example.ts",
    startLine: 40,
    endLine: 48,
  };
  const scope = {
    name: "render",
    qualifiedPath: "Example.render",
    kind: "method",
    parentQualifiedPath: null,
    declarationStartLine: 40,
    declarationEndLine: 48,
    parameterNames: ["café"],
    returnType: null,
    symbolRef: "repo:Example.render",
  };
  const focusedSource = {
    startLine: 42,
    endLine: 43,
    matchLine: null,
    rangeKind: null,
    matchSpansTruncated: false,
    lines: [
      {
        lineNumber: 42,
        text: 'const café = "🙂";',
        highlights: [[6, 10] as const],
        prefixTruncated: false,
        suffixTruncated: false,
      },
    ],
    linesOmittedBefore: false,
    linesOmittedAfter: false,
  };
  const populatedEvidence: UnifiedSearchRepositoryEvidence = {
    semanticContext: {
      scopes: [scope],
      scopeChainTruncated: false,
      preferredRead,
    },
    focusedSource,
  };
  const sourceOnlyEvidence: UnifiedSearchRepositoryEvidence = {
    semanticContext: null,
    focusedSource,
  };
  const scopesOnlyEvidence: UnifiedSearchRepositoryEvidence = {
    semanticContext: {
      scopes: [scope],
      scopeChainTruncated: false,
      preferredRead,
    },
    focusedSource: null,
  };
  const safety: ContentSafety[] = [
    { filtered: false, modifications: [] },
    { filtered: false, modifications: [] },
    { filtered: false, modifications: [] },
    { filtered: false, modifications: [] },
  ];
  const evidence: Array<UnifiedSearchRepositoryEvidence | null> = [
    populatedEvidence,
    sourceOnlyEvidence,
    scopesOnlyEvidence,
    null,
  ];

  return evidence.map((repositoryEvidence, index) => ({
    id: `structural-json-${index}`,
    resultType: "REPOSITORY_CODE",
    targetLabel: "owner/repo@v1.2.3",
    title: "render",
    summary: `legacy summary ${index}`,
    repositoryEvidence,
    contentSafety: safety[index],
    locator: {
      repoUrl: "https://github.com/owner/repo",
      gitRef: "853a80d0000000000000000000000000000000000",
      commitSha: "853a80d0000000000000000000000000000000000",
      filePath: "src/example.ts",
      repositoryFilePath: "src/example.ts",
      startLine: 42,
      endLine: 43,
    },
  }));
}

function expectStructuralSearchJsonPreserved(
  payload:
    | ReturnType<typeof buildUnifiedSearchSuccessPayload>
    | ReturnType<typeof buildUnifiedSearchStatusPayload>,
  hits: UnifiedSearchHit[],
): void {
  if (!payload.completed) {
    throw new Error("expected completed payload");
  }
  const payloadResults =
    "result" in payload ? payload.result.results : payload.results;
  expect(
    payloadResults.map(({ repositoryEvidence }) => repositoryEvidence),
  ).toEqual(
    hits.map(({ repositoryEvidence }) =>
      withoutFocusedSource(repositoryEvidence),
    ),
  );
  expect(payloadResults.map(({ locator }) => locator)).toEqual(
    hits.map(({ locator }) => locator),
  );
  for (const hit of payloadResults) {
    expect(hit).not.toHaveProperty("summary");
    expect(hit).not.toHaveProperty("contentSafety");
  }
}

function withoutFocusedSource(
  evidence: UnifiedSearchHit["repositoryEvidence"],
): UnifiedSearchHit["repositoryEvidence"] {
  if (!evidence) return evidence;
  const { focusedSource: _legacySource, ...current } = evidence;
  return current;
}

function v31JsonProjectionHits(): UnifiedSearchHit[] {
  const focusedSource: NonNullable<
    UnifiedSearchRepositoryEvidence["focusedSource"]
  > = {
    startLine: 10,
    endLine: 12,
    matchLine: null,
    rangeKind: null,
    matchSpansTruncated: false,
    lines: [
      {
        lineNumber: 10,
        text: "function router() {}",
        highlights: [],
        prefixTruncated: false,
        suffixTruncated: false,
      },
    ],
    linesOmittedBefore: false,
    linesOmittedAfter: false,
  };
  const matchedSource = {
    ...focusedSource,
    rangeKind: "match_window",
    lines: [{ ...focusedSource.lines[0]!, highlights: [[9, 15] as const] }],
  };
  const populatedEvidence: UnifiedSearchRepositoryEvidence = {
    semanticContext: null,
    bm25MatchFields: ["DOCUMENTATION"],
    focusedSource,
    matchedSource,
  };
  const nullV31Evidence: UnifiedSearchRepositoryEvidence = {
    semanticContext: null,
    bm25MatchFields: null,
    focusedSource,
    matchedSource: null,
  };

  return [
    {
      id: "v31-projection-populated",
      resultType: "DOCUMENTATION_PAGE",
      targetLabel: "site:example.com",
      title: "Guide",
      summary: "legacy documentation summary",
      highlights: { summary: [[0, 10]] },
      documentationPreview: { text: "# Guide", highlights: [] },
      repositoryEvidence: null,
      locator: { pageId: "guide-page" },
    },
    {
      id: "v31-projection-repository",
      resultType: "REPOSITORY_DOC",
      targetLabel: "owner/repo@main",
      title: "README",
      summary: "legacy repository summary",
      documentationPreview: null,
      repositoryEvidence: populatedEvidence,
      locator: {
        pageId: "repo-doc",
        repoUrl: "https://github.com/owner/repo",
        gitRef: "main",
        filePath: "README.md",
        startLine: 10,
        endLine: 12,
      },
    },
    {
      id: "v31-projection-null",
      resultType: "REPOSITORY_CODE",
      targetLabel: "owner/repo@main",
      title: "router",
      summary: "legacy source summary",
      highlights: { title: [[0, 6]] },
      documentationPreview: null,
      repositoryEvidence: nullV31Evidence,
      locator: {
        repoUrl: "https://github.com/owner/repo",
        gitRef: "main",
        filePath: "src/router.ts",
        startLine: 10,
        endLine: 12,
      },
    },
    {
      id: "v31-projection-absent",
      resultType: "REPOSITORY_CODE",
      targetLabel: "owner/repo@main",
      title: "legacy",
      summary: "legacy absent preview summary",
      repositoryEvidence: null,
      locator: {
        repoUrl: "https://github.com/owner/repo",
        gitRef: "main",
        filePath: "src/legacy.ts",
        startLine: 1,
        endLine: 2,
      },
    },
  ];
}

function incompleteOutcomeWithHits(
  hits: UnifiedSearchHit[],
): UnifiedSearchOutcome {
  if (defaultUnifiedSearchOutcome.state !== "completed") {
    throw new Error("expected completed outcome fixture");
  }
  return {
    state: "incomplete",
    completed: false,
    searchRef: "search-ref-v31-projection",
    progress: {
      searchRef: "search-ref-v31-projection",
      status: "INDEXING",
      targetsTotal: 1,
      targetsReady: 0,
      elapsedMs: 200,
      query: "router middleware",
      queryWarnings: [],
      sources: ["CODE", "DOCS"],
    },
    result: {
      ...defaultUnifiedSearchOutcome.result,
      results: hits,
      page: {
        ...defaultUnifiedSearchOutcome.result.page,
        returned: hits.length,
      },
    },
  };
}

function v31ProjectionFields(
  entries: ReadonlyArray<{
    summary?: string;
    highlights?: unknown;
    documentationPreview?: unknown;
    repositoryEvidence?: unknown;
  }>,
): Array<{
  hasDocumentationPreview: boolean;
  documentationPreview: unknown;
  repositoryEvidence: unknown;
  summary: string | undefined;
  highlights: unknown;
}> {
  return entries.map((entry) => ({
    hasDocumentationPreview: Object.hasOwn(entry, "documentationPreview"),
    documentationPreview: entry.documentationPreview,
    repositoryEvidence: entry.repositoryEvidence,
    summary: entry.summary,
    highlights: entry.highlights,
  }));
}

function expectedV31ProjectionFields(
  hits: UnifiedSearchHit[],
): ReturnType<typeof v31ProjectionFields> {
  return hits.map((hit) => ({
    hasDocumentationPreview: hit.documentationPreview !== undefined,
    documentationPreview: hit.documentationPreview,
    repositoryEvidence: withoutFocusedSource(hit.repositoryEvidence),
    summary: undefined,
    highlights: hit.highlights?.title
      ? { title: hit.highlights.title }
      : undefined,
  }));
}

describe("v31 JSON projection", () => {
  const params: UnifiedSearchParams = {
    targets: [{ registry: "NPM", packageName: "express" }],
    query: "router middleware",
  };

  it("preserves completed preview and repository evidence without legacy fields", () => {
    const hits = v31JsonProjectionHits();
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      params.query,
      params.query,
      completedOutcomeWithHits(hits),
    );

    expect(payload.completed).toBe(true);
    if (!payload.completed) throw new Error("expected completed payload");
    expect(v31ProjectionFields(payload.results)).toEqual(
      expectedV31ProjectionFields(hits),
    );
  });

  it("preserves incomplete preview and repository evidence branches", () => {
    const hits = v31JsonProjectionHits();
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      params.query,
      params.query,
      incompleteOutcomeWithHits(hits),
    );

    expect(payload.completed).toBe(false);
    expect(v31ProjectionFields(payload.results)).toEqual(
      expectedV31ProjectionFields(hits),
    );
  });

  it("preserves status preview and repository evidence branches", () => {
    const hits = v31JsonProjectionHits();
    const payload = buildUnifiedSearchStatusPayload(
      completedOutcomeWithHits(hits),
    );

    expect(payload.completed).toBe(true);
    if (!payload.completed)
      throw new Error("expected completed status payload");
    expect(v31ProjectionFields(payload.result.results)).toEqual(
      expectedV31ProjectionFields(hits),
    );
  });
});

describe("buildUnifiedSearchErrorPayload", () => {
  it("preserves backend indexing guidance, estimates, and alternatives", () => {
    const payload = buildUnifiedSearchErrorPayload(
      new CodeNavigationIndexingError(
        "Backend indexing message.",
        "idx-42",
        [{ version: "5.2.1", ref: "v5.2.1" }],
        [{ ref: "main" }],
        undefined,
        { lowerSeconds: 7, upperSeconds: 19, sampleCount: 9 },
        "Backend indexing hint.",
      ),
    );

    expect(payload).toEqual({
      error: "Backend indexing message.",
      code: "INDEXING",
      retryable: true,
      details: {
        indexingRef: "idx-42",
        availableVersions: [{ version: "5.2.1", ref: "v5.2.1" }],
        availableRefs: [{ ref: "main" }],
        indexingEstimate: { lowerSeconds: 7, upperSeconds: 19, sampleCount: 9 },
        hint: "Backend indexing hint.",
      },
    });
  });

  it("preserves backend not-found messages and alternatives", () => {
    const payload = buildUnifiedSearchErrorPayload(
      new CodeNavigationTargetNotFoundError(
        "Backend target message.",
        [{ version: "5.2.1", ref: "v5.2.1" }],
        undefined,
        undefined,
        {
          hint: "Backend target hint.",
          availableRefs: [{ ref: "main" }],
          suggestedRefs: [{ ref: "v5.2.1" }],
        },
      ),
    );

    expect(payload.error).toBe("Backend target message.");
    expect(payload.details?.availableVersions).toEqual([
      { version: "5.2.1", ref: "v5.2.1" },
    ]);
    expect(payload.details?.hint).toBe("Backend target hint.");
    expect(payload.details?.availableRefs).toEqual([{ ref: "main" }]);
    expect(payload.details?.suggestedRefs).toEqual([{ ref: "v5.2.1" }]);
  });
});

describe("buildUnifiedSearchSuccessPayload", () => {
  const params: UnifiedSearchParams = {
    targets: [{ registry: "NPM", packageName: "express" }],
    query: "router middleware",
    limit: 10,
    offset: 0,
    waitTimeoutMs: 30_000,
  };

  it("keeps legacy completed results compatible with the shared envelope", () => {
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      defaultUnifiedSearchOutcome,
    );

    expect(payload.completed).toBe(true);
    expect(payload.partialResults).toBe(false);
    expect(payload.results.length).toBe(1);
    expect(payload.results[0]).toMatchObject({
      type: "repository_code",
      target: "npm:express@4.18.2",
      title: "router middleware",
      highlights: {
        title: [[7, 17]],
      },
      locator: expect.objectContaining({
        filePath: "lib/router/index.js",
        language: "javascript",
      }),
    });
    expect(payload.results[0]?.followUp).toBe(
      'read target="npm:express@4.18.2" path="lib/router/index.js" start_line=42 end_line=57',
    );
    expect(payload.results[0]).not.toHaveProperty("score");
  });

  it("preserves structural search JSON for completed success builder", () => {
    const hits = structuralSearchJsonHits();
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      params.query,
      params.query,
      completedOutcomeWithHits(hits),
    );

    expect(payload.completed).toBe(true);
    expectStructuralSearchJsonPreserved(payload, hits);
  });

  it("preserves the pi-mono evidence contract and prefers its exact definition follow-up", () => {
    const commitSha = "853a80d0000000000000000000000000000000000";
    const filePath = "packages/coding-agent/src/core/compaction/compaction.ts";
    const hit: UnifiedSearchHit = {
      id: "pi-mono-compact",
      readTarget: {
        target: `github:badlogic/pi-mono@${commitSha}`,
        path: filePath,
        startLine: 858,
        endLine: 964,
      },
      resultType: "REPOSITORY_CODE",
      targetLabel: "badlogic/pi-mono@main",
      title: "compact",
      summary: "// Merge into single summary",
      locator: {
        repoUrl: "https://github.com/badlogic/pi-mono",
        gitRef: "served-ref",
        commitSha,
        requestedRef: "requested-ref-must-not-win",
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
          qualifiedPath: "Compaction.compact",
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
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      params.query,
      params.query,
      completedOutcomeWithHits([hit]),
    );

    expect(payload.results[0]?.locator).toEqual({
      repoUrl: "https://github.com/badlogic/pi-mono",
      gitRef: "served-ref",
      commitSha,
      requestedRef: "requested-ref-must-not-win",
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
        qualifiedPath: "Compaction.compact",
        kind: "function",
        relation: "encloses_match",
        definitionRange: {
          filePath,
          repositoryFilePath: filePath,
          startLine: 858,
          endLine: 964,
        },
      },
    });
    expect(payload.results[0]?.followUp).toBe(
      `read target="github:badlogic/pi-mono@${commitSha}" path="${filePath}" start_line=858 end_line=964`,
    );
    expect(payload.results[0]?.followUp).not.toContain("requested-ref");
  });

  it("keeps associated and truncated evidence as the focused follow-up", () => {
    const commitSha = "0123456789abcdef0123456789abcdef01234567";
    const hit: UnifiedSearchHit = {
      id: "associated",
      readTarget: {
        target: `github:owner/repo@${commitSha}`,
        path: "src/feature.ts",
        startLine: 44,
        endLine: 48,
      },
      resultType: "REPOSITORY_CODE",
      targetLabel: "owner/repo@main",
      title: "primarySymbol",
      locator: {
        repoUrl: "https://github.com/owner/repo",
        gitRef: "served-ref",
        commitSha,
        requestedRef: "main",
        filePath: "src/feature.ts",
        repositoryFilePath: "src/feature.ts",
        startLine: 44,
        endLine: 48,
        evidenceRange: {
          startLine: 44,
          endLine: 48,
          matchLine: 46,
          rangeKind: "match_window",
          matchSpansTruncated: true,
        },
        indexedRange: { startLine: 1, endLine: 120 },
        symbolContext: {
          name: "primarySymbol",
          kind: "function",
          relation: "associated_with_indexed_chunk",
          definitionRange: {
            filePath: "src/feature.ts",
            repositoryFilePath: "src/feature.ts",
            startLine: 1,
            endLine: 90,
          },
        },
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      params.query,
      params.query,
      completedOutcomeWithHits([hit]),
    );

    expect(payload.results[0]?.locator.symbolContext).toMatchObject({
      relation: "associated_with_indexed_chunk",
      definitionRange: { startLine: 1, endLine: 90 },
    });
    expect(payload.results[0]?.locator.evidenceRange?.matchSpansTruncated).toBe(
      true,
    );
    expect(payload.results[0]?.followUp).toBe(
      `read target="github:owner/repo@${commitSha}" path="src/feature.ts" start_line=44 end_line=48`,
    );
  });

  it("retains equal structured ranges when invalid spans leave the symbol associated", () => {
    const hit: UnifiedSearchHit = {
      id: "invalid-span-association",
      readTarget: {
        target: "github:owner/repo@exact-ref",
        path: "src/boundary.ts",
        startLine: 1,
        endLine: 1,
      },
      resultType: "REPOSITORY_CODE",
      targetLabel: "owner/repo@main",
      locator: {
        repoUrl: "https://github.com/owner/repo",
        gitRef: "exact-ref",
        filePath: "src/boundary.ts",
        repositoryFilePath: "src/boundary.ts",
        startLine: 1,
        endLine: 1,
        evidenceRange: {
          startLine: 1,
          endLine: 1,
          matchLine: 1,
          rangeKind: "match_window",
          matchSpansTruncated: false,
        },
        indexedRange: { startLine: 1, endLine: 1 },
        symbolContext: {
          name: "boundary",
          relation: "associated_with_indexed_chunk",
          definitionRange: {
            filePath: "src/boundary.ts",
            repositoryFilePath: "src/boundary.ts",
            startLine: 1,
            endLine: 1,
          },
        },
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      params.query,
      params.query,
      completedOutcomeWithHits([hit]),
    );

    expect(payload.results[0]?.locator).toMatchObject({
      startLine: 1,
      endLine: 1,
      evidenceRange: { startLine: 1, endLine: 1 },
      indexedRange: { startLine: 1, endLine: 1 },
      symbolContext: {
        relation: "associated_with_indexed_chunk",
        definitionRange: { startLine: 1, endLine: 1 },
      },
    });
    expect(payload.results[0]?.followUp).toContain(
      'path="src/boundary.ts" start_line=1 end_line=1',
    );
  });

  it("uses repository-root paths for package-monorepo evidence and definition follow-ups", () => {
    const commitSha = "0123456789abcdef0123456789abcdef01234567";
    const baseLocator = {
      registry: "npm",
      packageName: "workspace-package",
      version: "1.0.0",
      repoUrl: "https://github.com/owner/monorepo",
      gitRef: "v1.0.0",
      commitSha,
      requestedRef: "v1.0.0",
      filePath: "src/index.ts",
      repositoryFilePath: "packages/workspace-package/src/index.ts",
      startLine: 20,
      endLine: 24,
      evidenceRange: {
        startLine: 20,
        endLine: 24,
        matchLine: 22,
        rangeKind: "match_window",
        matchSpansTruncated: false,
      },
      indexedRange: { startLine: 1, endLine: 60 },
    } as const;
    const hits: UnifiedSearchHit[] = [
      {
        id: "package-evidence",
        readTarget: {
          target: `github:owner/monorepo@${commitSha}`,
          path: "packages/workspace-package/src/index.ts",
          startLine: 20,
          endLine: 24,
        },
        resultType: "REPOSITORY_CODE",
        targetLabel: "npm:workspace-package@1.0.0",
        title: "associated",
        locator: {
          ...baseLocator,
          symbolContext: {
            name: "associated",
            relation: "associated_with_indexed_chunk",
          },
        },
      },
      {
        id: "package-definition",
        readTarget: {
          target: `github:owner/monorepo@${commitSha}`,
          path: "packages/workspace-package/src/index.ts",
          startLine: 10,
          endLine: 40,
        },
        resultType: "REPOSITORY_CODE",
        targetLabel: "npm:workspace-package@1.0.0",
        title: "defined",
        locator: {
          ...baseLocator,
          symbolContext: {
            name: "defined",
            kind: "function",
            relation: "encloses_match",
            definitionRange: {
              filePath: "src/index.ts",
              repositoryFilePath: "packages/workspace-package/src/index.ts",
              startLine: 10,
              endLine: 40,
            },
          },
        },
      },
    ];

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      params.query,
      params.query,
      completedOutcomeWithHits(hits),
    );

    expect(payload.results.map((result) => result.followUp)).toEqual([
      `read target="github:owner/monorepo@${commitSha}" path="packages/workspace-package/src/index.ts" start_line=20 end_line=24`,
      `read target="github:owner/monorepo@${commitSha}" path="packages/workspace-package/src/index.ts" start_line=10 end_line=40`,
    ]);
    expect(payload.results[0]?.locator.filePath).toBe("src/index.ts");
    expect(payload.results[0]?.locator.repositoryFilePath).toBe(
      "packages/workspace-package/src/index.ts",
    );
  });

  it("centres a capped large-definition follow-up on evidence without changing its structured range", () => {
    const hit: UnifiedSearchHit = {
      id: "large-definition",
      readTarget: {
        target: "github:owner/repo@exact-served-ref",
        path: "src/large.ts",
        startLine: 269,
        endLine: 1286,
      },
      resultType: "REPOSITORY_CODE",
      targetLabel: "owner/repo@main",
      title: "largeFunction",
      locator: {
        repoUrl: "https://github.com/owner/repo",
        gitRef: "exact-served-ref",
        filePath: "src/large.ts",
        repositoryFilePath: "src/large.ts",
        startLine: 984,
        endLine: 994,
        evidenceRange: {
          startLine: 984,
          endLine: 994,
          matchLine: 989,
          matchSpansTruncated: false,
        },
        symbolContext: {
          name: "largeFunction",
          relation: "encloses_match",
          definitionRange: {
            filePath: "src/large.ts",
            repositoryFilePath: "src/large.ts",
            startLine: 269,
            endLine: 1286,
          },
        },
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      params.query,
      params.query,
      completedOutcomeWithHits([hit]),
    );

    expect(
      payload.results[0]?.locator.symbolContext?.definitionRange?.endLine,
    ).toBe(1286);
    expect(payload.results[0]?.followUp).toBe(
      'read target="github:owner/repo@exact-served-ref" path="src/large.ts" start_line=840 end_line=1139',
    );

    const endEvidenceHit: UnifiedSearchHit = {
      ...hit,
      id: "large-definition-end-evidence",
      locator: {
        ...hit.locator,
        startLine: 1200,
        endLine: 1210,
        evidenceRange: {
          startLine: 1200,
          endLine: 1210,
          matchLine: 1205,
          matchSpansTruncated: false,
        },
      },
    };
    const endEvidencePayload = buildUnifiedSearchSuccessPayload(
      params,
      params.query,
      params.query,
      completedOutcomeWithHits([endEvidenceHit]),
    );
    expect(endEvidencePayload.results[0]?.followUp).toBe(
      'read target="github:owner/repo@exact-served-ref" path="src/large.ts" start_line=987 end_line=1286',
    );

    const oversizedEvidenceHit: UnifiedSearchHit = {
      ...hit,
      id: "large-definition-oversized-evidence",
      locator: {
        ...hit.locator,
        startLine: 600,
        endLine: 950,
        evidenceRange: {
          startLine: 600,
          endLine: 950,
          matchLine: 900,
          matchSpansTruncated: true,
        },
      },
    };
    const oversizedEvidencePayload = buildUnifiedSearchSuccessPayload(
      params,
      params.query,
      params.query,
      completedOutcomeWithHits([oversizedEvidenceHit]),
    );
    expect(oversizedEvidencePayload.results[0]?.followUp).toBe(
      'read target="github:owner/repo@exact-served-ref" path="src/large.ts" start_line=751 end_line=1050',
    );
  });

  it("does not generate a repository follow-up without an exact served revision", () => {
    const hit: UnifiedSearchHit = {
      id: "missing-exact-revision",
      resultType: "REPOSITORY_CODE",
      targetLabel: "owner/repo@main",
      locator: {
        repoUrl: "https://github.com/owner/repo",
        requestedRef: "main",
        filePath: "src/index.ts",
        repositoryFilePath: "src/index.ts",
        startLine: 10,
        endLine: 12,
        evidenceRange: {
          startLine: 10,
          endLine: 12,
          matchLine: 11,
          matchSpansTruncated: false,
        },
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      params.query,
      params.query,
      completedOutcomeWithHits([hit]),
    );

    expect(payload.results[0]?.followUp).toBe(
      "follow-up unavailable: missing exact revision",
    );
    expect(payload.results[0]?.followUp).not.toContain("requestedRef");
  });

  it("keeps the match in capped oversized evidence without an enclosing definition", () => {
    const hit: UnifiedSearchHit = {
      id: "oversized-associated-evidence",
      readTarget: {
        target: "github:owner/repo@exact-served-ref",
        path: "src/evidence.ts",
        startLine: 600,
        endLine: 950,
      },
      resultType: "REPOSITORY_CODE",
      targetLabel: "owner/repo@main",
      locator: {
        repoUrl: "https://github.com/owner/repo",
        gitRef: "exact-served-ref",
        filePath: "src/evidence.ts",
        repositoryFilePath: "src/evidence.ts",
        startLine: 600,
        endLine: 950,
        evidenceRange: {
          startLine: 600,
          endLine: 950,
          matchLine: 940,
          matchSpansTruncated: true,
        },
        symbolContext: {
          name: "associated",
          relation: "associated_with_indexed_chunk",
        },
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      params.query,
      params.query,
      completedOutcomeWithHits([hit]),
    );

    expect(payload.results[0]?.followUp).toBe(
      'read target="github:owner/repo@exact-served-ref" path="src/evidence.ts" start_line=651 end_line=950',
    );
  });

  it("preserves identity-only and absent symbol context without changing legacy locators", () => {
    const baseHit: UnifiedSearchHit = {
      id: "identity-only",
      resultType: "REPOSITORY_CODE",
      targetLabel: "npm:express@4.18.2",
      locator: {
        registry: "npm",
        packageName: "express",
        version: "4.18.2",
        filePath: "lib/router/index.js",
        startLine: 1,
        endLine: 1,
        symbolContext: {
          name: "router",
          relation: "associated_with_indexed_chunk",
        },
      },
    };
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      params.query,
      params.query,
      completedOutcomeWithHits([
        baseHit,
        {
          ...baseHit,
          id: "absent-symbol",
          locator: { ...baseHit.locator, symbolContext: undefined },
        },
      ]),
    );

    expect(payload.results[0]?.locator.symbolContext).toEqual({
      name: "router",
      relation: "associated_with_indexed_chunk",
    });
    expect(Object.keys(payload.results[0]!.locator.symbolContext!)).toEqual([
      "name",
      "relation",
    ]);
    expect(payload.results[1]?.locator).not.toHaveProperty("symbolContext");
    expect(payload.results[0]?.locator).toMatchObject({
      filePath: "lib/router/index.js",
      startLine: 1,
      endLine: 1,
    });
  });

  it("allows repository doc hits without gitRef", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const hit = defaultUnifiedSearchOutcome.result.results[0]!;
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      {
        ...defaultUnifiedSearchOutcome,
        result: {
          ...defaultUnifiedSearchOutcome.result,
          results: [
            {
              ...hit,
              resultType: "REPOSITORY_DOC",
              targetLabel: "expressjs/express",
              readTarget: { target: "github:expressjs/express/README.md" },
              locator: {
                ...hit.locator,
                pageId: "github:expressjs/express/README.md",
                repoUrl: "https://github.com/expressjs/express",
                gitRef: undefined,
                filePath: "README.md",
              },
            },
          ],
        },
      },
    );

    expect(payload.results[0]?.type).toBe("repository_doc");
    expect(payload.results[0]?.target).toBe("github:expressjs/express");
    expect(payload.results[0]?.followUp).toContain(
      'read target="github:expressjs/express/README.md"',
    );
  });

  it("retains documentation locators and renders the selected heading explicitly", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const hit = defaultUnifiedSearchOutcome.result.results[0]!;
    const docsReadTarget =
      "https://expressjs.com/en/guide/routing.html?publisher=express";
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      {
        ...defaultUnifiedSearchOutcome,
        result: {
          ...defaultUnifiedSearchOutcome.result,
          results: [
            {
              ...hit,
              resultType: "DOCUMENTATION_PAGE",
              readTarget: {
                target: docsReadTarget,
                selector: "route-handlers",
              },
              locator: {
                pageId: "legacy-routing-id",
                docsReadTarget,
                sourceUrl: `${docsReadTarget}#route-handlers`,
                startLine: 20,
                endLine: 35,
              },
            },
          ],
        },
      },
    );

    expect(payload.results[0]?.locator).toMatchObject({
      docsReadTarget,
      pageId: "legacy-routing-id",
      sourceUrl: `${docsReadTarget}#route-handlers`,
    });
    expect(payload.results[0]?.followUp).toBe(
      `read target=${JSON.stringify(docsReadTarget)} selector="route-handlers"`,
    );
  });

  it("retains hosted-page evidence coordinates without replaying them against a later publication", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const hit = defaultUnifiedSearchOutcome.result.results[0]!;
    const docsReadTarget = "https://docs.example.test/guide";
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      {
        ...defaultUnifiedSearchOutcome,
        result: {
          ...defaultUnifiedSearchOutcome.result,
          results: [
            {
              ...hit,
              resultType: "DOCUMENTATION_PAGE",
              readTarget: { target: docsReadTarget },
              locator: {
                pageId: docsReadTarget,
                docsReadTarget,
                sourceUrl: docsReadTarget,
                startLine: 81,
                endLine: 93,
              },
            },
          ],
        },
      },
    );

    expect(payload.results[0]?.locator).toMatchObject({
      docsReadTarget,
      startLine: 81,
      endLine: 93,
    });
    expect(payload.results[0]?.followUp).toBe(
      `read target=${JSON.stringify(docsReadTarget)}`,
    );
  });

  it("canonicalizes repository hit target labels containing @ in refs", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const hit = defaultUnifiedSearchOutcome.result.results[0]!;
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      {
        ...defaultUnifiedSearchOutcome,
        result: {
          ...defaultUnifiedSearchOutcome.result,
          results: [
            {
              ...hit,
              locator: {
                ...hit.locator,
                repoUrl: "https://github.com/n8n-io/n8n",
              },
              targetLabel: "n8n-io/n8n@n8n@2.26.5",
            },
          ],
        },
      },
    );

    expect(payload.results[0]?.target).toBe("github:n8n-io/n8n@n8n@2.26.5");
  });

  it.each([undefined, true])(
    "omits default-valued query echo fields %s",
    (allowPartialResults) => {
      const built = buildUnifiedSearchParams({
        query: "router middleware",
        targets: params.targets,
        allowPartialResults,
      });
      expect(built.params.allowPartialResults).toBe(true);
      const payload = buildUnifiedSearchSuccessPayload(
        built.params,
        "router middleware",
        "router middleware",
        defaultUnifiedSearchOutcome,
      );

      // Default limit/offset/waitTimeoutMs/allowPartialResults all omitted.
      // No `compiled` because it equals raw. No `warnings` because empty.
      expect(payload.query).toEqual({
        raw: "router middleware",
      });
    },
  );

  it("normalises incomplete outcomes without partial results", () => {
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      {
        state: "incomplete",
        completed: false,
        searchRef: "search-ref-123",
        progress: {
          searchRef: "search-ref-123",
          status: "INDEXING",
          targetsTotal: 1,
          targetsReady: 0,
          elapsedMs: 200,
          query: "router middleware",
          queryWarnings: [],
          sources: ["CODE"],
        },
      },
    );

    expect(payload).toEqual({
      query: { raw: "router middleware" },
      completed: false,
      hasMore: false,
      results: [],
      searchRef: "search-ref-123",
      progress: {
        status: "INDEXING",
        targetsReady: 0,
        targetsTotal: 1,
        elapsedMs: 200,
        query: "router middleware",
        next: 'search_status search_ref="search-ref-123" wait_timeout_ms=30000',
      },
    });
    expect(payload).not.toHaveProperty("partialResults");
  });

  it("normalises incomplete outcomes with ready partial results", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }

    const payload = buildUnifiedSearchSuccessPayload(
      { ...params, allowPartialResults: true },
      "router middleware",
      "router middleware",
      {
        state: "incomplete",
        completed: false,
        searchRef: "search-ref-123",
        result: {
          ...defaultUnifiedSearchOutcome.result,
          partialResults: true,
        },
        progress: {
          searchRef: "search-ref-123",
          status: "INDEXING",
          targetsTotal: 2,
          targetsReady: 1,
          elapsedMs: 200,
          query: "router middleware",
          queryWarnings: [],
          sources: ["CODE"],
        },
      },
    );

    expect(payload.completed).toBe(false);
    expect(payload.query).not.toHaveProperty("allowPartialResults");
    expect(payload.partialResults).toBe(true);
    expect(payload.results.length).toBe(1);
    expect(payload.results[0]?.target).toBe("npm:express@4.18.2");
  });

  it("preserves false on an incomplete result snapshot", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      {
        state: "incomplete",
        completed: false,
        searchRef: "search-ref-interim",
        result: {
          ...defaultUnifiedSearchOutcome.result,
          partialResults: false,
        },
        progress: {
          searchRef: "search-ref-interim",
          status: "INDEXING",
          targetsTotal: 1,
          targetsReady: 1,
          elapsedMs: 200,
          query: "router middleware",
          queryWarnings: [],
          sources: ["CODE"],
        },
      },
    );

    expect(payload.completed).toBe(false);
    if (payload.completed) throw new Error("expected incomplete payload");
    expect(payload.partialResults).toBe(false);
  });

  it("preserves true on a completed initial result", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      {
        ...defaultUnifiedSearchOutcome,
        result: {
          ...defaultUnifiedSearchOutcome.result,
          partialResults: true,
        },
      },
    );

    expect(payload.completed).toBe(true);
    expect(payload.partialResults).toBe(true);
  });

  it("preserves terminal deferred evidence and directs a later new search", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      {
        state: "incomplete",
        completed: false,
        searchRef: "search-ref-deferred",
        result: defaultUnifiedSearchOutcome.result,
        progress: {
          searchRef: "search-ref-deferred",
          status: "DEFERRED",
          targetsTotal: 2,
          targetsReady: 1,
          elapsedMs: 600_000,
          query: "router middleware",
          queryWarnings: [],
          sources: ["CODE"],
        },
      },
    );

    expect(payload.completed).toBe(false);
    if (payload.completed) throw new Error("expected incomplete payload");
    expect(payload.results).toHaveLength(1);
    expect(payload.progress).toMatchObject({
      status: "DEFERRED",
      targetsReady: 1,
      targetsTotal: 2,
      next: "rerun search",
    });
    expect(payload.progress?.next).not.toContain("search_status");
  });

  it("preserves an unrecognized status without polling it", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      {
        state: "incomplete",
        completed: false,
        searchRef: "search-ref-future",
        result: defaultUnifiedSearchOutcome.result,
        progress: {
          searchRef: "search-ref-future",
          status: "FUTURE_SESSION_STATE",
          targetsTotal: 2,
          targetsReady: 1,
          elapsedMs: 600_000,
          query: "router middleware",
          queryWarnings: [],
          sources: ["CODE"],
        },
      },
    );

    expect(payload.completed).toBe(false);
    if (payload.completed) throw new Error("expected incomplete payload");
    expect(payload.results).toHaveLength(1);
    expect(payload.progress).toMatchObject({
      status: "FUTURE_SESSION_STATE",
      next: "rerun search",
    });
    expect(payload.progress?.next).not.toContain("search_status");
  });

  it("projects stale hit freshness into compact fields and warnings", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const outcome: UnifiedSearchOutcome = {
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        results: [
          {
            ...defaultUnifiedSearchOutcome.result.results[0]!,
            requestedTargetLabel: "npm:express latest",
            freshTargetLabel: "npm:express@5.2.1",
            servedTargetLabel: "npm:express@5.1.0",
            freshness: "STALE",
          },
        ],
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      outcome,
    );

    expect(payload.results[0]).toMatchObject({
      requestedTarget: "npm:express latest",
      freshTarget: "npm:express@5.2.1",
      servedTarget: "npm:express@5.1.0",
      freshness: "STALE",
    });
    expect(payload.warnings).toContain(
      "requested npm:express latest; served older snapshot npm:express@5.1.0 while npm:express@5.2.1 indexes.",
    );
  });

  it("canonicalizes stale repository hit freshness labels", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const outcome: UnifiedSearchOutcome = {
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        results: [
          {
            ...defaultUnifiedSearchOutcome.result.results[0]!,
            locator: {
              ...defaultUnifiedSearchOutcome.result.results[0]!.locator,
              repoUrl: "https://github.com/n8n-io/n8n",
            },
            targetLabel: "n8n-io/n8n@n8n@2.26.5",
            requestedTargetLabel: "n8n-io/n8n@n8n@2.26.5",
            freshTargetLabel: "n8n-io/n8n@n8n@2.26.9",
            servedTargetLabel: "n8n-io/n8n@n8n@2.26.5",
            freshness: "STALE",
          },
        ],
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      outcome,
    );

    expect(payload.results[0]).toMatchObject({
      target: "github:n8n-io/n8n@n8n@2.26.5",
      requestedTarget: "github:n8n-io/n8n@n8n@2.26.5",
      freshTarget: "github:n8n-io/n8n@n8n@2.26.9",
      servedTarget: "github:n8n-io/n8n@n8n@2.26.5",
      freshness: "STALE",
    });
    expect(payload.warnings).toContain(
      "requested github:n8n-io/n8n@n8n@2.26.5; served older snapshot github:n8n-io/n8n@n8n@2.26.5 while github:n8n-io/n8n@n8n@2.26.9 indexes.",
    );
  });

  it("suppresses version-prefix-only package stale hit warnings", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const outcome: UnifiedSearchOutcome = {
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        results: [
          {
            ...defaultUnifiedSearchOutcome.result.results[0]!,
            requestedTargetLabel: "npm:express@5.2.1",
            freshTargetLabel: "npm:express@5.2.1",
            servedTargetLabel: "npm:express@v5.2.1",
            freshness: "STALE",
          },
        ],
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      outcome,
    );

    expect(payload.results[0]).not.toHaveProperty("freshness");
    expect(payload.warnings).toBeUndefined();
  });

  it("keeps follow-up commands pinned to served locator identity", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const outcome: UnifiedSearchOutcome = {
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        results: [
          {
            ...defaultUnifiedSearchOutcome.result.results[0]!,
            targetLabel: "npm:express latest",
            requestedTargetLabel: "npm:express latest",
            freshTargetLabel: "npm:express@5.2.1",
            servedTargetLabel: "npm:express@4.18.2",
            freshness: "STALE",
            locator: {
              ...defaultUnifiedSearchOutcome.result.results[0]!.locator,
              version: "4.18.2",
            },
          },
        ],
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      outcome,
    );

    expect(payload.results[0]?.followUp).toContain(
      'target="npm:express@4.18.2"',
    );
    expect(payload.results[0]?.followUp).not.toContain("5.2.1");
  });

  it("projects source targetResolution into actionable warnings", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const outcome: UnifiedSearchOutcome = {
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        sourceStatus: [
          {
            ...defaultUnifiedSearchOutcome.result.sourceStatus[0]!,
            targetResolution: {
              requested: {
                repoUrl: "https://github.com/expressjs/express",
                gitRef: "HEAD",
              },
              resolvedRequested: {
                repoUrl: "https://github.com/expressjs/express",
                gitRef: "main",
                commitSha: "def456789abc",
              },
              served: {
                repoUrl: "https://github.com/expressjs/express",
                gitRef: "main",
                commitSha: "abc123789def",
              },
              freshness: "fallback_recent",
              freshnessReason: "ref_resolution_deferred",
              indexingRef: "idx_123",
              availableVersions: [],
              availableRefs: [{ ref: "main" }, { ref: "v4.18.2" }],
              suggestedRefs: [{ ref: "express-v4.18.2" }],
            },
          },
        ],
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      outcome,
    );

    expect(payload.sourceStatus?.[0]?.targetResolution?.freshness).toBe(
      "fallback_recent",
    );
    expect(payload.warnings?.join("\n")).toContain(
      "Using recent indexed snapshot while branch resolution is deferred",
    );
    expect(payload.warnings?.join("\n")).toContain("queryable now");
    expect(payload.warnings?.join("\n")).toContain("suggested refs");
  });

  it("keeps provisional hits queryable and visible with their search reference", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const outcome: UnifiedSearchOutcome = {
      state: "incomplete",
      completed: false,
      searchRef: "search-ref-provisional",
      result: {
        ...defaultUnifiedSearchOutcome.result,
        sourceStatus: [
          {
            ...defaultUnifiedSearchOutcome.result.sourceStatus[0]!,
            codeIndexState: "PROVISIONAL",
            targetResolution: {
              requested: {
                repoUrl: "https://github.com/expressjs/express",
                gitRef: "main",
              },
              resolvedRequested: {
                repoUrl: "https://github.com/expressjs/express",
                gitRef: "main",
                commitSha: "def456789abc",
              },
              served: {
                repoUrl: "https://github.com/expressjs/express",
                gitRef: "main",
                commitSha: "abc123789def",
              },
              freshness: "provisional",
              freshnessReason: "exact_provisional",
              indexingRef: "idx_123",
              availableVersions: [],
              availableRefs: [],
            },
          },
        ],
      },
      progress: {
        searchRef: "search-ref-provisional",
        status: "INDEXING",
        targetsTotal: 1,
        targetsReady: 1,
        elapsedMs: 100,
        query: "router middleware",
        queryWarnings: [],
        sources: ["CODE"],
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      outcome,
    );

    expect(payload).toMatchObject({
      completed: false,
      searchRef: "search-ref-provisional",
      results: [{ type: "repository_code" }],
      sourceStatus: [
        {
          codeIndexState: "PROVISIONAL",
          targetResolution: {
            freshness: "provisional",
            freshnessReason: "exact_provisional",
            indexingRef: "idx_123",
            served: {
              commitSha: "abc123789def",
            },
          },
        },
      ],
    });
    expect(payload.warnings?.join("\n")).toContain(
      "provisional (still indexing)",
    );
  });

  it("canonicalizes source-status repository labels", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      {
        ...defaultUnifiedSearchOutcome,
        result: {
          ...defaultUnifiedSearchOutcome.result,
          sourceStatus: [
            {
              ...defaultUnifiedSearchOutcome.result.sourceStatus[0]!,
              targetResolution: {
                availableVersions: [],
                availableRefs: [],
                requested: { repoUrl: "https://github.com/n8n-io/n8n" },
                resolvedRequested: { repoUrl: "https://github.com/n8n-io/n8n" },
                served: { repoUrl: "https://github.com/n8n-io/n8n" },
              },
              targetLabel: "n8n-io/n8n@n8n@2.26.5",
              requestedTargetLabel: "n8n-io/n8n@n8n@2.26.5",
              freshTargetLabel: "n8n-io/n8n@n8n@2.26.9",
              servedTargetLabel: "n8n-io/n8n@n8n@2.26.5",
              codeIndexState: "STALE",
            },
          ],
        },
      },
    );

    expect(payload.sourceStatus?.[0]).toMatchObject({
      targetLabel: "github:n8n-io/n8n@n8n@2.26.5",
      requestedTarget: "github:n8n-io/n8n@n8n@2.26.5",
      freshTarget: "github:n8n-io/n8n@n8n@2.26.9",
      servedTarget: "github:n8n-io/n8n@n8n@2.26.5",
    });
  });

  it("dedupes identical freshness warnings across hits sharing a state", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const baseHit = defaultUnifiedSearchOutcome.result.results[0]!;
    // Five hits all stale on the same target — agents should see one
    // warning, not five copies of the same string.
    const staleHit = {
      ...baseHit,
      requestedTargetLabel: "npm:zod latest",
      freshTargetLabel: "npm:zod@4.4.4",
      servedTargetLabel: "npm:zod@4.4.3",
      freshness: "STALE" as const,
    };
    const outcome: UnifiedSearchOutcome = {
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        results: [staleHit, staleHit, staleHit, staleHit, staleHit],
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "schema",
      "schema",
      outcome,
    );

    const matches = (payload.warnings ?? []).filter((entry) =>
      entry.includes("served older snapshot npm:zod@4.4.3"),
    );
    expect(matches).toHaveLength(1);
  });

  it("omits non-actionable current freshness metadata from hits", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const outcome: UnifiedSearchOutcome = {
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        results: [
          {
            ...defaultUnifiedSearchOutcome.result.results[0]!,
            requestedTargetLabel: "expressjs/express",
            freshTargetLabel: "expressjs/express@master",
            servedTargetLabel: "expressjs/express@master",
            freshness: "CURRENT",
          },
        ],
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      outcome,
    );

    expect(payload.results[0]).not.toHaveProperty("requestedTarget");
    expect(payload.results[0]).not.toHaveProperty("freshTarget");
    expect(payload.results[0]).not.toHaveProperty("servedTarget");
    expect(payload.results[0]).not.toHaveProperty("freshness");
    expect(payload.warnings).toBeUndefined();
  });

  it("projects progress freshness warnings without result hits", () => {
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      {
        state: "incomplete",
        completed: false,
        searchRef: "search-ref-123",
        progress: {
          searchRef: "search-ref-123",
          status: "INDEXING",
          targetsTotal: 1,
          targetsReady: 0,
          elapsedMs: 200,
          query: "router middleware",
          queryWarnings: [],
          sources: ["CODE"],
          targets: [
            {
              requested: "https://github.com/foo/bar default branch",
              resolvedRequested: "main@def456",
              served: "main@abc123",
              freshness: "STALE",
            },
          ],
        },
      },
    );

    expect(payload.warnings).toContain(
      "requested https://github.com/foo/bar default branch; served older snapshot main@abc123 while main@def456 indexes.",
    );
  });

  it("canonicalizes repository progress target labels", () => {
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      {
        state: "incomplete",
        completed: false,
        searchRef: "search-ref-123",
        progress: {
          searchRef: "search-ref-123",
          status: "INDEXING",
          targetsTotal: 1,
          targetsReady: 0,
          elapsedMs: 200,
          query: "router middleware",
          queryWarnings: [],
          sources: ["CODE"],
          targets: [
            {
              targetResolution: {
                availableVersions: [],
                availableRefs: [],
                requested: { repoUrl: "https://github.com/n8n-io/n8n" },
                resolvedRequested: { repoUrl: "https://github.com/n8n-io/n8n" },
                served: { repoUrl: "https://github.com/n8n-io/n8n" },
              },
              requested: "n8n-io/n8n@n8n@2.26.5",
              resolvedRequested: "n8n-io/n8n@n8n@2.26.9",
              served: "n8n-io/n8n@n8n@2.26.5",
              freshness: "STALE",
            },
          ],
        },
      },
    );

    if (payload.completed) {
      throw new Error("expected incomplete payload");
    }
    expect(payload.progress?.targets?.[0]).toMatchObject({
      requested: "github:n8n-io/n8n@n8n@2.26.5",
      resolvedRequested: "github:n8n-io/n8n@n8n@2.26.9",
      served: "github:n8n-io/n8n@n8n@2.26.5",
    });
    expect(payload.warnings).toContain(
      "requested github:n8n-io/n8n@n8n@2.26.5; served older snapshot github:n8n-io/n8n@n8n@2.26.5 while github:n8n-io/n8n@n8n@2.26.9 indexes.",
    );
  });

  it("projects progress targetResolution retry candidates without result hits", () => {
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      {
        state: "incomplete",
        completed: false,
        searchRef: "search-ref-123",
        progress: {
          searchRef: "search-ref-123",
          status: "INDEXING",
          targetsTotal: 1,
          targetsReady: 0,
          elapsedMs: 200,
          query: "router middleware",
          queryWarnings: [],
          sources: ["CODE"],
          targets: [
            {
              requested: "https://github.com/foo/bar default branch",
              freshness: "INDEXING",
              indexingRef: "idx_123",
              targetResolution: {
                requested: {
                  repoUrl: "https://github.com/foo/bar",
                },
                resolvedRequested: {
                  repoUrl: "https://github.com/foo/bar",
                  gitRef: "main",
                },
                freshness: "indexing",
                freshnessReason: "requested_ref_indexing",
                indexingRef: "idx_123",
                availableVersions: [],
                availableRefs: [{ ref: "main" }, { ref: "v1.2.3" }],
                suggestedRefs: [{ ref: "foo-v1.2.3" }],
              },
            },
          ],
        },
      },
    );

    expect(payload.completed).toBe(false);
    if (payload.completed) {
      throw new Error("expected incomplete payload");
    }
    expect(payload.progress?.targets?.[0]?.targetResolution?.freshness).toBe(
      "indexing",
    );
    expect(
      payload.progress?.targets?.[0]?.targetResolution?.availableRefs,
    ).toEqual([{ ref: "main" }, { ref: "v1.2.3" }]);
    expect(
      payload.progress?.targets?.[0]?.targetResolution?.suggestedRefs,
    ).toEqual([{ ref: "foo-v1.2.3" }]);
    expect(payload.warnings?.join("\n")).toContain("queryable now");
    expect(payload.warnings?.join("\n")).toContain("suggested refs");
  });

  it("suppresses stale candidates for an incomplete progress target that is already current", () => {
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      {
        state: "incomplete",
        completed: false,
        searchRef: "search-ref-current",
        progress: {
          searchRef: "search-ref-current",
          status: "SEARCHING",
          targetsTotal: 2,
          targetsReady: 1,
          elapsedMs: 200,
          query: "router middleware",
          queryWarnings: [],
          sources: ["CODE"],
          targets: [
            {
              requested: "github:foo/bar@def456",
              resolvedRequested: "github:foo/bar@def456",
              served: "github:foo/bar@def456",
              freshness: "CURRENT",
              availableRefs: [{ ref: "abc123" }],
            },
          ],
        },
      },
    );

    expect(payload.completed).toBe(false);
    if (payload.completed) throw new Error("expected incomplete payload");
    expect(payload.progress?.targets?.[0]?.availableRefs).toEqual([
      { ref: "abc123" },
    ]);
    expect(payload.warnings).toBeUndefined();
  });

  it("surfaces docs coverage on progress targets while polling", () => {
    const payload = buildUnifiedSearchSuccessPayload(
      { targets: [{ site: "site:expressjs.com" }], query: "router" },
      "router",
      "router",
      {
        state: "incomplete",
        completed: false,
        searchRef: "search-ref-coverage",
        progress: {
          searchRef: "search-ref-coverage",
          status: "INDEXING",
          targetsTotal: 1,
          targetsReady: 0,
          elapsedMs: 200,
          query: "router",
          queryWarnings: [],
          sources: ["DOCS"],
          targets: [
            {
              requested: "site:expressjs.com",
              coverage: { coverageState: "PARTIAL", pagesCrawled: 12 },
            },
          ],
        },
      },
    );

    expect(payload.completed).toBe(false);
    if (payload.completed) throw new Error("expected incomplete payload");
    expect(payload.progress?.targets?.[0]?.coverage?.coverageState).toBe(
      "PARTIAL",
    );
    expect(payload.warnings?.join("\n")).toContain(
      "published docs coverage is partial",
    );
    expect(payload.warnings?.join("\n")).not.toContain("retry");
    expect(payload.warnings?.join("\n")).not.toContain("indexing");
  });

  it("warns about partial docs coverage even when the search reports completed", () => {
    // Regression for the crawl-in-progress case: the backend can report
    // `completed: true` with zero results while a site re-crawl withholds
    // already-indexed content. Without a coverage warning the caller reads
    // an authoritative "no documentation exists".
    const payload = buildUnifiedSearchSuccessPayload(
      { targets: [{ site: "site:expressjs.com" }], query: "router" },
      "router",
      "router",
      {
        state: "completed",
        completed: true,
        result: {
          query: "router",
          queryWarnings: [],
          sources: ["DOCS"],
          results: [],
          page: { offset: 0, limit: 10, returned: 0, hasMore: false },
          partialResults: false,
          sourceStatus: [
            {
              source: "DOCS",
              targetLabel: "site:expressjs.com",
              appliedFilters: [],
              ignoredFilters: [],
              incompatibleFilters: [],
              appliedQueryFeatures: [],
              ignoredQueryFeatures: [],
              incompatibleQueryFeatures: [],
              suggestedSiteTargets: [],
              suggestedSiteTargetsTruncated: false,
              contributors: [],
              coverage: {
                coverageState: "PARTIAL",
                pagesCrawled: 42,
                frontierRemaining: 158,
              },
            },
          ],
        },
      },
    );

    expect(payload.completed).toBe(true);
    expect(payload.sourceStatus?.[0]?.coverage?.coverageState).toBe("PARTIAL");
    const warnings = payload.warnings?.join("\n") ?? "";
    expect(warnings).toContain("published docs coverage is partial");
    expect(warnings).toContain("42 published pages");
    expect(warnings).toContain("158 discovered pages outside this snapshot");
    expect(warnings).not.toContain("retry");
    expect(warnings).not.toContain("indexing");
  });

  it("does not echo a PARTIAL coverage note that infers indexing progress", () => {
    const payload = buildUnifiedSearchSuccessPayload(
      { targets: [{ site: "site:expressjs.com" }], query: "router" },
      "router",
      "router",
      {
        state: "completed",
        completed: true,
        result: {
          query: "router",
          queryWarnings: [],
          sources: ["DOCS"],
          results: [],
          page: { offset: 0, limit: 10, returned: 0, hasMore: false },
          partialResults: false,
          sourceStatus: [
            {
              source: "DOCS",
              targetLabel: "site:expressjs.com",
              appliedFilters: [],
              ignoredFilters: [],
              incompatibleFilters: [],
              appliedQueryFeatures: [],
              ignoredQueryFeatures: [],
              incompatibleQueryFeatures: [],
              suggestedSiteTargets: [],
              suggestedSiteTargetsTruncated: false,
              contributors: [],
              coverage: {
                coverageState: "PARTIAL",
                note: "Site crawl is in progress",
              },
            },
          ],
        },
      },
    );

    const warnings = payload.warnings?.join("\n") ?? "";
    expect(warnings).not.toContain("Site crawl is in progress");
    expect(warnings).toContain("published docs coverage is partial");
  });

  it("describes capped published coverage without retry advice", () => {
    const payload = buildUnifiedSearchSuccessPayload(
      { targets: [{ site: "site:expressjs.com" }], query: "router" },
      "router",
      "router",
      {
        state: "completed",
        completed: true,
        result: {
          query: "router",
          queryWarnings: [],
          sources: ["DOCS"],
          results: [],
          page: { offset: 0, limit: 10, returned: 0, hasMore: false },
          partialResults: false,
          sourceStatus: [
            {
              source: "DOCS",
              targetLabel: "site:expressjs.com",
              appliedFilters: [],
              ignoredFilters: [],
              incompatibleFilters: [],
              appliedQueryFeatures: [],
              ignoredQueryFeatures: [],
              incompatibleQueryFeatures: [],
              suggestedSiteTargets: [],
              suggestedSiteTargetsTruncated: false,
              contributors: [],
              coverage: {
                coverageState: "CAPPED",
                coverageReason: "page_limit_reached",
                pagesCrawled: 500,
              },
            },
          ],
        },
      },
    );

    const warnings = payload.warnings?.join("\n") ?? "";
    expect(warnings).toContain("published docs coverage is capped");
    expect(warnings).toContain("page_limit_reached");
    expect(warnings).not.toContain("retry shortly");
  });

  it("stays silent for complete docs coverage", () => {
    const payload = buildUnifiedSearchSuccessPayload(
      { targets: [{ site: "site:expressjs.com" }], query: "router" },
      "router",
      "router",
      {
        state: "completed",
        completed: true,
        result: {
          query: "router",
          queryWarnings: [],
          sources: ["DOCS"],
          results: [],
          page: { offset: 0, limit: 10, returned: 0, hasMore: false },
          partialResults: false,
          sourceStatus: [
            {
              source: "DOCS",
              targetLabel: "site:expressjs.com",
              appliedFilters: [],
              ignoredFilters: [],
              incompatibleFilters: [],
              appliedQueryFeatures: [],
              ignoredQueryFeatures: [],
              incompatibleQueryFeatures: [],
              suggestedSiteTargets: [],
              suggestedSiteTargetsTruncated: false,
              contributors: [],
              coverage: { coverageState: "COMPLETE", pagesCrawled: 200 },
            },
          ],
        },
      },
    );

    expect(payload.sourceStatus).toEqual([
      {
        source: "docs",
        targetLabel: "site:expressjs.com",
      },
    ]);
    expect(payload.warnings).toBeUndefined();
  });

  it("retains healthy documentation contributors without duplicate pair metadata", () => {
    const outcome: UnifiedSearchOutcome = {
      state: "completed",
      completed: true,
      searchRef: "search-ref-contributors",
      result: {
        query: "router",
        queryWarnings: [],
        sources: ["DOCS"],
        results: [
          {
            id: "doc-1",
            resultType: "DOCUMENTATION_PAGE",
            targetLabel: "npm:express@5.1.0",
            locator: {
              pageId: "routing",
              registry: "npm",
              packageName: "express",
            },
          },
        ],
        page: { offset: 0, limit: 10, returned: 1, hasMore: false },
        partialResults: false,
        evidenceNotice:
          "Pending work may change the disclosed documentation evidence.",
        sourceStatus: [
          {
            source: "DOCS",
            targetLabel: "npm:express@5.1.0",
            servedTargetLabel: "npm:express@5.1.0",
            targetResolution: {
              freshness: "current",
              availableVersions: [],
              availableRefs: [],
            },
            indexingStatus: "INDEXED",
            codeIndexState: "CURRENT",
            resultCount: 3,
            appliedFilters: [],
            ignoredFilters: [],
            incompatibleFilters: [],
            appliedQueryFeatures: [],
            ignoredQueryFeatures: [],
            incompatibleQueryFeatures: [],
            suggestedSiteTargets: [],
            suggestedSiteTargetsTruncated: false,
            note: "Documentation indexing in progress",
            coverage: { coverageState: "CAPPED", pagesCrawled: 480 },
            contributors: [
              {
                kind: "REPOSITORY_DOCS",
                state: "SEARCHED",
                freshness: "CURRENT",
                resultCount: 1,
                repositoryUrl: "https://github.com/expressjs/express",
                commitSha: "0123456789abcdef0123456789abcdef01234567",
                siteUrl: "https://ignored.example.com/repository-docs",
                coverage: { coverageState: "NONE", pagesCrawled: 69 },
              },
              {
                kind: "DOCPACK",
                state: "SEARCHED",
                freshness: "STALE",
                resultCount: 2,
                siteKey: "expressjs.com",
                siteUrl: "https://expressjs.com/en/guide",
                repositoryUrl: "https://github.com/ignored/docpack",
                commitSha: "ignored-docpack-sha",
                coverage: {
                  coverageState: "CAPPED",
                  coverageReason: "artifact_size",
                  pagesCrawled: 480,
                  frontierRemaining: null,
                  artifactOverflowPageCount: 12,
                  estimatedTotalPages: 700,
                  note: "Published documentation reached the artifact limit.",
                },
              },
              {
                kind: "DOCPACK",
                state: "PENDING",
                resultCount: 0,
                siteKey: "api.example.com",
                siteUrl: "https://api.example.com/reference",
              },
            ],
          },
        ],
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      {
        targets: [{ registry: "NPM", packageName: "express" }],
        query: "router",
      },
      "router",
      "router",
      outcome,
    );

    expect(payload.evidenceNotice).toBe(outcome.result.evidenceNotice);
    expect(payload.sourceStatus).toEqual([
      {
        source: "docs",
        targetLabel: "npm:express@5.1.0",
        contributors: [
          {
            kind: "REPOSITORY_DOCS",
            state: "SEARCHED",
            freshness: "CURRENT",
            resultCount: 1,
            repositoryUrl: "https://github.com/expressjs/express",
            commitSha: "0123456789abcdef0123456789abcdef01234567",
          },
          {
            kind: "DOCPACK",
            state: "SEARCHED",
            freshness: "STALE",
            resultCount: 2,
            siteKey: "expressjs.com",
            siteUrl: "https://expressjs.com/en/guide",
            coverage: {
              coverageState: "CAPPED",
              coverageReason: "artifact_size",
              pagesCrawled: 480,
              frontierRemaining: null,
              artifactOverflowPageCount: 12,
              estimatedTotalPages: 700,
              note: "Published documentation reached the artifact limit.",
            },
          },
          {
            kind: "DOCPACK",
            state: "PENDING",
            resultCount: 0,
            siteKey: "api.example.com",
            siteUrl: "https://api.example.com/reference",
          },
        ],
      },
    ]);
    expect(payload.sourceStatus?.[0]).not.toHaveProperty("resultCount");
    expect(payload.sourceStatus?.[0]).not.toHaveProperty("coverage");
    expect(payload.sourceStatus?.[0]).not.toHaveProperty("targetResolution");
    expect(payload.warnings).toBeUndefined();

    const statusPayload = buildUnifiedSearchStatusPayload(outcome);
    if (!statusPayload.completed) throw new Error("expected completed payload");
    expect(statusPayload.result.evidenceNotice).toBe(payload.evidenceNotice);
    expect(statusPayload.result.sourceStatus).toEqual(payload.sourceStatus);

    const emptyOutcome: UnifiedSearchOutcome = {
      ...outcome,
      result: {
        ...outcome.result,
        results: [],
        page: { ...outcome.result.page, returned: 0 },
      },
    };
    const emptyPayload = buildUnifiedSearchSuccessPayload(
      {
        targets: [{ registry: "NPM", packageName: "express" }],
        query: "router",
      },
      "router",
      "router",
      emptyOutcome,
    );
    expect(emptyPayload.sourceStatus).toEqual(payload.sourceStatus);

    const emptyStatusPayload = buildUnifiedSearchStatusPayload(emptyOutcome);
    if (!emptyStatusPayload.completed) {
      throw new Error("expected completed empty status payload");
    }
    expect(emptyStatusPayload.result.sourceStatus).toEqual(
      payload.sourceStatus,
    );
  });

  it("keeps independently actionable source context beside contributors", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const outcome: UnifiedSearchOutcome = {
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        sources: ["DOCS"],
        sourceStatus: [
          {
            source: "DOCS",
            targetLabel: "npm:express@5.1.0",
            targetResolution: {
              requested: {
                kind: "package_exact_version",
                registry: "npm",
                packageName: "express",
                version: "5.1.0",
              },
              freshness: "unavailable",
              freshnessReason: "no_current_fallback",
              availableVersions: [],
              availableRefs: [],
            },
            resultCount: 0,
            appliedFilters: [],
            ignoredFilters: [],
            incompatibleFilters: [],
            appliedQueryFeatures: [],
            ignoredQueryFeatures: [],
            incompatibleQueryFeatures: [],
            suggestedSiteTargets: [],
            suggestedSiteTargetsTruncated: false,
            note: "Repository documentation is unavailable for this version.",
            contributors: [
              {
                kind: "REPOSITORY_DOCS",
                state: "UNAVAILABLE",
                resultCount: 0,
                repositoryUrl: "https://github.com/expressjs/express",
                commitSha: "0123456789abcdef0123456789abcdef01234567",
              },
            ],
          },
        ],
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      {
        targets: [{ registry: "NPM", packageName: "express" }],
        query: "router",
      },
      "router",
      "router",
      outcome,
    );

    expect(payload.sourceStatus?.[0]).toMatchObject({
      note: "Repository documentation is unavailable for this version.",
      targetResolution: { freshness: "unavailable" },
      contributors: [{ kind: "REPOSITORY_DOCS", state: "UNAVAILABLE" }],
    });
  });

  it("keeps actionable indexing resolution beside contributors without promoting a warning", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const outcome: UnifiedSearchOutcome = {
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        sources: ["DOCS"],
        sourceStatus: [
          {
            source: "DOCS",
            targetLabel: "npm:express@5.1.0",
            targetResolution: {
              requested: {
                repoUrl: "https://github.com/expressjs/express",
                gitRef: "main",
              },
              freshness: "indexing",
              freshnessReason: "requested_ref_indexing",
              indexingRef: "idx_express_main",
              availableVersions: [],
              availableRefs: [{ ref: "main" }],
            },
            appliedFilters: [],
            ignoredFilters: [],
            incompatibleFilters: [],
            appliedQueryFeatures: [],
            ignoredQueryFeatures: [],
            incompatibleQueryFeatures: [],
            suggestedSiteTargets: [],
            suggestedSiteTargetsTruncated: false,
            contributors: [
              {
                kind: "REPOSITORY_DOCS",
                state: "SEARCHED",
                freshness: "CURRENT",
                resultCount: 1,
                repositoryUrl: "https://github.com/expressjs/express",
                commitSha: "0123456789abcdef0123456789abcdef01234567",
              },
            ],
          },
        ],
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      {
        targets: [{ registry: "NPM", packageName: "express" }],
        query: "router",
      },
      "router",
      "router",
      outcome,
    );

    expect(payload.sourceStatus?.[0]?.targetResolution).toMatchObject({
      freshness: "indexing",
      indexingRef: "idx_express_main",
      availableRefs: [{ ref: "main" }],
    });
    expect(payload.warnings).toBeUndefined();
  });

  it("preserves ordered site recovery suggestions and the exact false truncation value", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const payload = buildUnifiedSearchSuccessPayload(
      { targets: [{ site: "site:example.com" }], query: "router" },
      "router",
      "router",
      {
        ...defaultUnifiedSearchOutcome,
        result: {
          ...defaultUnifiedSearchOutcome.result,
          results: [],
          sourceStatus: [
            {
              source: "DOCS",
              targetLabel: "site:example.com",
              appliedFilters: [],
              ignoredFilters: [],
              incompatibleFilters: [],
              appliedQueryFeatures: [],
              ignoredQueryFeatures: [],
              incompatibleQueryFeatures: [],
              suggestedSiteTargets: [
                "site:example.com/docs",
                "site:example.com/guide",
              ],
              suggestedSiteTargetsTruncated: false,
              contributors: [],
            },
          ],
        },
      },
    );

    expect(payload.sourceStatus).toEqual([
      {
        source: "docs",
        targetLabel: "site:example.com",
        suggestedSiteTargets: [
          "site:example.com/docs",
          "site:example.com/guide",
        ],
        suggestedSiteTargetsTruncated: false,
      },
    ]);
  });

  it("preserves truncated site recovery suggestions in search-status results", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }
    const payload = buildUnifiedSearchStatusPayload({
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        results: [],
        sourceStatus: [
          {
            source: "DOCS",
            targetLabel: "site:example.com",
            appliedFilters: [],
            ignoredFilters: [],
            incompatibleFilters: [],
            appliedQueryFeatures: [],
            ignoredQueryFeatures: [],
            incompatibleQueryFeatures: [],
            suggestedSiteTargets: ["site:example.com/docs"],
            suggestedSiteTargetsTruncated: true,
            contributors: [],
          },
        ],
      },
    });

    expect(payload.completed).toBe(true);
    if (!payload.completed) throw new Error("expected completed payload");
    expect(payload.result.sourceStatus).toEqual([
      {
        source: "docs",
        targetLabel: "site:example.com",
        suggestedSiteTargets: ["site:example.com/docs"],
        suggestedSiteTargetsTruncated: true,
      },
    ]);
  });

  it("preserves site requestedTargets and targetResolution in progress payloads", () => {
    const payload = buildUnifiedSearchSuccessPayload(
      { targets: [{ site: "site:expressjs.com" }], query: "router" },
      "router",
      "router",
      {
        state: "incomplete",
        completed: false,
        searchRef: "search-ref-site",
        progress: {
          searchRef: "search-ref-site",
          status: "INDEXING",
          targetsTotal: 1,
          targetsReady: 0,
          elapsedMs: 200,
          query: "router",
          queryWarnings: [],
          sources: ["DOCS"],
          requestedTargets: [{ site: "site:expressjs.com" }],
          targets: [
            {
              requested: "site:expressjs.com",
              freshness: "INDEXING",
              targetResolution: {
                requested: { kind: "site", site: "site:expressjs.com" },
                freshness: "indexing",
                availableVersions: [],
                availableRefs: [],
              },
            },
          ],
        },
      },
    );

    expect(payload.completed).toBe(false);
    if (payload.completed) {
      throw new Error("expected incomplete payload");
    }
    expect(payload.progress?.requestedTargets).toEqual([
      { site: "site:expressjs.com" },
    ]);
    expect(
      payload.progress?.targets?.[0]?.targetResolution?.requested?.site,
    ).toBe("site:expressjs.com");
  });
});

describe("buildSourceStatusWarnings — sourceStatus → warnings promotion", () => {
  it("returns empty when source status is undefined or empty", () => {
    expect(buildSourceStatusWarnings(undefined)).toEqual([]);
    expect(buildSourceStatusWarnings([])).toEqual([]);
  });

  it("promotes incompatibleQueryFeatures into a structured message", () => {
    const warnings = buildSourceStatusWarnings([
      {
        source: "docs",
        targetLabel: "npm:zod@4.3.6",
        incompatibleQueryFeatures: ["kind"],
        note: "Incompatible with query features: kind",
      },
    ]);
    expect(warnings).toEqual([
      "Source 'docs' for npm:zod@4.3.6: incompatible query features [kind]",
    ]);
  });

  it("combines multiple reasons in a single warning", () => {
    const warnings = buildSourceStatusWarnings([
      {
        source: "docs",
        targetLabel: "npm:express@5.2.1",
        incompatibleQueryFeatures: ["lang"],
        ignoredFilters: ["fileIntent"],
      },
    ]);
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain("incompatible query features [lang]");
    expect(warnings[0]).toContain("ignored filters [fileIntent]");
  });

  it("falls back to the free-form note when no structured fields fired", () => {
    const warnings = buildSourceStatusWarnings([
      {
        source: "code",
        targetLabel: "npm:express@5.2.1",
        note: "Index rebuilt 5 minutes ago.",
      },
    ]);
    expect(warnings).toEqual([
      "Source 'code' for npm:express@5.2.1: Index rebuilt 5 minutes ago.",
    ]);
  });

  it("prefers compact lifecycle note over raw target-resolution details for terminal states", () => {
    const warnings = buildSourceStatusWarnings([
      {
        source: "code",
        targetLabel: "githits-com/no-such-repo",
        targetResolution: {
          requested: { repoUrl: "https://github.com/githits-com/no-such-repo" },
          resolvedRequested: {
            repoUrl: "https://github.com/githits-com/no-such-repo",
            gitRef: "HEAD",
          },
          freshness: "indexing",
          freshnessReason: "no_current_fallback",
          availableVersions: [],
          availableRefs: [],
        },
        indexingStatus: "UNRESOLVABLE",
        codeIndexState: "UNRESOLVABLE",
        note: "Repository ref cannot be resolved",
      },
    ]);

    expect(warnings).toEqual([
      "Source 'code' for github:githits-com/no-such-repo: Repository ref cannot be resolved (UNRESOLVABLE)",
    ]);
  });

  it("uses canonical repo target formatting for source-status warnings", () => {
    const warnings = buildSourceStatusWarnings([
      {
        source: "code",
        targetLabel: "n8n-io/n8n@n8n@2.26.5",
        targetResolution: {
          requested: {
            repoUrl: "https://github.com/n8n-io/n8n",
            gitRef: "n8n@2.26.5",
          },
          freshness: "unavailable",
          availableVersions: [],
          availableRefs: [],
        },
        indexingStatus: "UNRESOLVABLE",
        codeIndexState: "UNRESOLVABLE",
        note: "Repository ref cannot be resolved",
      },
    ]);

    expect(warnings).toEqual([
      "Source 'code' for github:n8n-io/n8n@n8n@2.26.5: Repository ref cannot be resolved (UNRESOLVABLE)",
    ]);
  });

  it("preserves providerless backend repo labels when structured target resolution is absent", () => {
    const warnings = buildSourceStatusWarnings([
      {
        source: "code",
        targetLabel: "n8n-io/n8n@n8n@2.26.5",
        indexingStatus: "UNRESOLVABLE",
        codeIndexState: "UNRESOLVABLE",
        note: "Repository ref cannot be resolved",
      },
    ]);

    expect(warnings).toEqual([
      "Source 'code' for n8n-io/n8n@n8n@2.26.5: Repository ref cannot be resolved (UNRESOLVABLE)",
    ]);
  });

  it("produces one warning per source-status entry, preserving order", () => {
    const warnings = buildSourceStatusWarnings([
      {
        source: "docs",
        targetLabel: "npm:zod@4.3.6",
        incompatibleQueryFeatures: ["kind"],
      },
      {
        source: "code",
        targetLabel: "npm:zod@4.3.6",
        ignoredFilters: ["pathPrefix"],
      },
    ]);
    expect(warnings.length).toBe(2);
    expect(warnings[0]).toContain("docs");
    expect(warnings[1]).toContain("code");
  });

  it("does not warn for stale source status without label divergence", () => {
    expect(
      buildSourceStatusWarnings([
        {
          source: "code",
          targetLabel: "npm:express@5.1.0",
          codeIndexState: "STALE",
        },
      ]),
    ).toEqual([]);
  });

  it("does not warn when requested is floating but fresh and served match", () => {
    expect(
      buildSourceStatusWarnings([
        {
          source: "code",
          targetLabel: "githits-com/githits-cli",
          requestedTarget: "githits-com/githits-cli",
          freshTarget: "githits-com/githits-cli@HEAD",
          servedTarget: "githits-com/githits-cli@HEAD",
          codeIndexState: "STALE",
        },
      ]),
    ).toEqual([]);
  });

  it("does not warn when only a package version v-prefix differs", () => {
    expect(
      buildSourceStatusWarnings([
        {
          source: "code",
          targetLabel: "npm:express@5.2.1",
          requestedTarget: "npm:express@5.2.1",
          freshTarget: "npm:express@5.2.1",
          servedTarget: "npm:express@v5.2.1",
          codeIndexState: "STALE",
        },
      ]),
    ).toEqual([]);
  });

  it.each(["example/router", "github:example/router"])(
    "warns for distinct tags on %s",
    (repo) => {
      const fresh = `${repo}@v1.0`;
      const served = `${repo}@1.0`;
      expect(
        buildSourceStatusWarnings([
          {
            source: "code",
            targetLabel: fresh,
            requestedTarget: fresh,
            freshTarget: fresh,
            servedTarget: served,
            codeIndexState: "STALE",
          },
        ]),
      ).toEqual([
        `requested ${fresh}; served older snapshot ${served} while ${fresh} indexes.`,
      ]);
    },
  );

  it("warns for stale source status when labels diverge", () => {
    expect(
      buildSourceStatusWarnings([
        {
          source: "code",
          targetLabel: "npm:express@5.1.0",
          requestedTarget: "npm:express latest",
          freshTarget: "npm:express@5.2.1",
          servedTarget: "npm:express@5.1.0",
          codeIndexState: "STALE",
        },
      ]),
    ).toEqual([
      "requested npm:express latest; served older snapshot npm:express@5.1.0 while npm:express@5.2.1 indexes.",
    ]);
  });
});

describe("buildUnifiedSearchSuccessPayload — sourceStatus warnings on completed payloads", () => {
  function buildOutcomeWithStatus(
    overrides: Record<string, unknown>,
  ): UnifiedSearchOutcome {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed fixture");
    }
    const sourceStatus = [
      {
        ...defaultUnifiedSearchOutcome.result.sourceStatus[0],
        ...overrides,
      },
    ];
    return {
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        sourceStatus,
      },
    } as UnifiedSearchOutcome;
  }

  const params: UnifiedSearchParams = {
    targets: [{ registry: "NPM", packageName: "zod" }],
    query: "parse kind:function",
    sources: ["DOCS"],
    limit: 10,
    offset: 0,
    waitTimeoutMs: 30_000,
  };

  it("emits warnings[] when a source reports incompatibleQueryFeatures (B5 repro)", () => {
    const outcome = buildOutcomeWithStatus({
      source: "DOCS",
      targetLabel: "npm:zod@4.3.6",
      incompatibleQueryFeatures: ["kind"],
      note: "Incompatible with query features: kind",
    });
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "parse kind:function",
      "parse kind:function",
      outcome,
    );
    expect(payload.completed).toBe(true);
    expect(payload.warnings).toEqual([
      "Source 'docs' for npm:zod@4.3.6: incompatible query features [kind]",
    ]);
    // Structured detail is still available alongside.
    expect(payload.sourceStatus?.[0]?.incompatibleQueryFeatures).toEqual([
      "kind",
    ]);
  });

  it("omits warnings[] when sourceStatus is healthy", () => {
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      defaultUnifiedSearchOutcome,
    );
    expect(payload.warnings).toBeUndefined();
  });

  it("retains both repository tags alongside a freshness warning with hits", () => {
    const fresh = "github:example/router@v1.0";
    const served = "github:example/router@1.0";
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router",
      "router",
      buildOutcomeWithStatus({
        targetLabel: fresh,
        requestedTargetLabel: fresh,
        freshTargetLabel: fresh,
        servedTargetLabel: served,
        codeIndexState: "STALE",
      }),
    );
    expect(payload.results?.length).toBeGreaterThan(0);
    expect(payload.sourceStatus?.[0]).toMatchObject({
      requestedTarget: fresh,
      freshTarget: fresh,
      servedTarget: served,
      codeIndexState: "STALE",
    });
    expect(payload.warnings).toEqual([
      `requested ${fresh}; served older snapshot ${served} while ${fresh} indexes.`,
    ]);
  });

  it("retains source and target context on completed empty results", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed fixture");
    }
    const outcome: UnifiedSearchOutcome = {
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        results: [],
        page: {
          ...defaultUnifiedSearchOutcome.result.page,
          returned: 0,
          hasMore: false,
        },
        sourceStatus: [
          {
            source: "CODE",
            targetLabel: "github:expressjs/express#master",
            requestedTargetLabel: "expressjs/express default branch",
            freshTargetLabel: "expressjs/express@master",
            servedTargetLabel: "expressjs/express@master",
            indexingStatus: "INDEXING",
            codeIndexState: "INDEXING",
            resultCount: 0,
            appliedFilters: [],
            ignoredFilters: [],
            incompatibleFilters: [],
            appliedQueryFeatures: [],
            ignoredQueryFeatures: [],
            incompatibleQueryFeatures: [],
            suggestedSiteTargets: [],
            suggestedSiteTargetsTruncated: false,
            contributors: [],
            targetResolution: {
              requested: {
                repoUrl: "https://github.com/expressjs/express",
                gitRef: "master",
              },
              resolvedRequested: {
                repoUrl: "https://github.com/expressjs/express",
                gitRef: "master",
                commitSha: "def456789abc",
              },
              freshness: "indexing",
              freshnessReason: "requested_ref_indexing",
              indexingRef: "idx_123",
              availableVersions: [],
              availableRefs: [{ ref: "master" }],
            },
          },
        ],
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      outcome,
    );

    expect(payload.completed).toBe(true);
    expect(payload.results).toEqual([]);
    expect(payload.warnings).toBeUndefined();
    expect(payload.sourceStatus?.[0]).toMatchObject({
      source: "code",
      targetLabel: "github:expressjs/express@master",
      requestedTarget: "expressjs/express default branch",
      servedTarget: "github:expressjs/express@master",
      indexingStatus: "INDEXING",
      codeIndexState: "INDEXING",
      resultCount: 0,
    });
  });

  it("does not warn for healthy lifecycle states on completed empty results", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed fixture");
    }
    const sourceStatus = defaultUnifiedSearchOutcome.result.sourceStatus[0];
    if (!sourceStatus) throw new Error("expected source status fixture");
    const outcome: UnifiedSearchOutcome = {
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        results: [],
        page: {
          ...defaultUnifiedSearchOutcome.result.page,
          returned: 0,
          hasMore: false,
        },
        sourceStatus: [
          {
            ...sourceStatus,
            indexingStatus: "INDEXED",
            codeIndexState: "CURRENT",
            resultCount: 0,
          },
        ],
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      outcome,
    );

    expect(payload.warnings).toBeUndefined();
    expect(payload.sourceStatus?.[0]).toMatchObject({
      indexingStatus: "INDEXED",
      codeIndexState: "CURRENT",
      resultCount: 0,
    });
  });

  it("warns for bare provisional code state on completed responses", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed fixture");
    }
    const sourceStatus = defaultUnifiedSearchOutcome.result.sourceStatus[0];
    if (!sourceStatus) throw new Error("expected source status fixture");
    const outcome: UnifiedSearchOutcome = {
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        results: [],
        page: {
          ...defaultUnifiedSearchOutcome.result.page,
          returned: 0,
          hasMore: false,
        },
        sourceStatus: [
          {
            ...sourceStatus,
            indexingStatus: "INDEXED",
            codeIndexState: "PROVISIONAL",
            targetResolution: undefined,
            resultCount: 0,
          },
        ],
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      outcome,
    );

    expect(payload.warnings?.join("\n")).toContain(
      "code index state provisional (still indexing)",
    );
    expect(payload.sourceStatus?.[0]).toMatchObject({
      codeIndexState: "PROVISIONAL",
    });
  });

  it("omits redundant requested and fresh labels on completed empty results", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed fixture");
    }
    const sourceStatus = defaultUnifiedSearchOutcome.result.sourceStatus[0];
    if (!sourceStatus) throw new Error("expected source status fixture");
    const outcome: UnifiedSearchOutcome = {
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        results: [],
        page: {
          ...defaultUnifiedSearchOutcome.result.page,
          returned: 0,
          hasMore: false,
        },
        sourceStatus: [
          {
            ...sourceStatus,
            targetLabel: "npm:express@5.2.1",
            requestedTargetLabel: "npm:express@5.2.1",
            freshTargetLabel: "npm:express@v5.2.1",
            servedTargetLabel: "npm:express@5.2.1",
            indexingStatus: "INDEXED",
            codeIndexState: "CURRENT",
            resultCount: 0,
          },
        ],
      },
    };

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "router middleware",
      "router middleware",
      outcome,
    );

    expect(payload.sourceStatus?.[0]?.servedTarget).toBe("npm:express@5.2.1");
    expect(payload.sourceStatus?.[0]?.requestedTarget).toBeUndefined();
    expect(payload.sourceStatus?.[0]?.freshTarget).toBeUndefined();
  });

  it("omits warnings[] for current targetResolution on floating repo targets", () => {
    const outcome = buildOutcomeWithStatus({
      source: "CODE",
      targetLabel: "githits-com/githits-cli",
      targetResolution: {
        requested: {
          kind: "repo_default_branch",
          repoUrl: "https://github.com/githits-com/githits-cli",
        },
        resolvedRequested: {
          repoUrl: "https://github.com/githits-com/githits-cli",
          gitRef: "HEAD",
          commitSha: "fd3d47cec611714272f68692b6fc91db575b41bf",
        },
        served: {
          repoUrl: "https://github.com/githits-com/githits-cli",
          gitRef: "HEAD",
          commitSha: "fd3d47cec611714272f68692b6fc91db575b41bf",
        },
        freshness: "current",
        freshnessReason: "head_refresh_deferred_within_ttl",
        availableVersions: [],
        availableRefs: [],
      },
    });

    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "tracking",
      "tracking",
      outcome,
    );

    expect(payload.warnings).toBeUndefined();
    expect(payload.sourceStatus).toBeUndefined();
  });

  it("includes parser warnings ahead of sourceStatus warnings at top level", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed fixture");
    }
    const outcome = {
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        queryWarnings: ["unrecognised qualifier 'xyz:'"],
        sourceStatus: [
          {
            ...defaultUnifiedSearchOutcome.result.sourceStatus[0],
            incompatibleQueryFeatures: ["kind"],
          },
        ],
      },
    } as UnifiedSearchOutcome;
    const payload = buildUnifiedSearchSuccessPayload(
      params,
      "parse kind:function",
      "parse kind:function",
      outcome,
    );
    expect(payload.warnings).toEqual([
      "unrecognised qualifier 'xyz:'",
      expect.stringContaining("incompatible query features [kind]"),
    ]);
    // Parser warnings remain on the query echo for callers that
    // specifically inspect the parser-warning surface.
    expect(payload.query.warnings).toEqual(["unrecognised qualifier 'xyz:'"]);
  });
});

describe("buildUnifiedSearchStatusPayload — combined warnings", () => {
  it("appends sourceStatus warnings after parser warnings", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed fixture");
    }
    const outcome = {
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        queryWarnings: ["unrecognised qualifier 'xyz:'"],
        sourceStatus: [
          {
            ...defaultUnifiedSearchOutcome.result.sourceStatus[0],
            incompatibleQueryFeatures: ["kind"],
          },
        ],
      },
    } as UnifiedSearchOutcome;

    const payload = buildUnifiedSearchStatusPayload(outcome);
    if (!payload.completed) throw new Error("expected completed payload");
    expect(payload.result.warnings).toEqual([
      "unrecognised qualifier 'xyz:'",
      expect.stringContaining("incompatible query features [kind]"),
    ]);
  });

  it("drops prior-ref guidance when a waited search completes exact-current", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed fixture");
    }
    const sourceStatus = defaultUnifiedSearchOutcome.result.sourceStatus[0];
    if (!sourceStatus) throw new Error("expected source status fixture");
    const requestedCommit = "e8100a10da49858cfa8d26883d170e9cc8281988";
    const outcome: UnifiedSearchOutcome = {
      ...defaultUnifiedSearchOutcome,
      searchRef: "waited-search-ref",
      result: {
        ...defaultUnifiedSearchOutcome.result,
        results: defaultUnifiedSearchOutcome.result.results.map((result) => ({
          ...result,
          targetLabel: `github:dmmulroy/anti-slop@${requestedCommit}`,
        })),
        sourceStatus: [
          {
            ...sourceStatus,
            targetLabel: `github:dmmulroy/anti-slop@${requestedCommit}`,
            requestedTargetLabel: `github:dmmulroy/anti-slop@${requestedCommit}`,
            freshTargetLabel: `github:dmmulroy/anti-slop@${requestedCommit}`,
            servedTargetLabel: `github:dmmulroy/anti-slop@${requestedCommit}`,
            indexingStatus: "INDEXED",
            codeIndexState: "CURRENT",
            targetResolution: {
              requested: {
                repoUrl: "https://github.com/dmmulroy/anti-slop",
                gitRef: requestedCommit,
              },
              resolvedRequested: {
                repoUrl: "https://github.com/dmmulroy/anti-slop",
                gitRef: requestedCommit,
                commitSha: requestedCommit,
              },
              served: {
                repoUrl: "https://github.com/dmmulroy/anti-slop",
                gitRef: requestedCommit,
                commitSha: requestedCommit,
              },
              freshness: "current",
              freshnessReason: "exact_current",
              availableVersions: [],
              availableRefs: [
                { ref: "cd064fe602b5915ff35e1e1c20836ca9bcb3729a" },
              ],
            },
          },
        ],
      },
    };

    const payload = buildUnifiedSearchStatusPayload(outcome);
    if (!payload.completed) throw new Error("expected completed payload");
    expect(payload.result.warnings).toBeUndefined();
    expect(payload.result.sourceStatus?.[0]?.targetResolution).toMatchObject({
      freshness: "current",
      freshnessReason: "exact_current",
      served: { commitSha: requestedCommit },
    });
  });
});

describe("buildUnifiedSearchErrorPayload", () => {
  it("maps errors to the shared error envelope", () => {
    const payload = buildUnifiedSearchErrorPayload(new Error("boom"));

    expect(payload).toEqual({
      error: "boom",
      code: "UNKNOWN",
      retryable: false,
    });
  });

  it("preserves REF_NOT_FOUND prose and structured suggestions", () => {
    const payload = buildUnifiedSearchErrorPayload(
      new CodeNavigationRefNotFoundError(
        "Repository ref cannot be resolved for github:openai/codex@1.2.3.",
        {
          code: "REF_NOT_FOUND",
          repoUrl: "https://github.com/openai/codex",
          requestedRef: "1.2.3",
          availableRefs: [{ ref: "main" }],
          suggestedRefs: [{ ref: "codex@1.2.3" }, { ref: "v1.2.3" }],
        },
      ),
    );

    expect(payload).toEqual({
      error: "Repository ref cannot be resolved for github:openai/codex@1.2.3.",
      code: "REF_NOT_FOUND",
      retryable: false,
      details: {
        repoUrl: "https://github.com/openai/codex",
        requestedRef: "1.2.3",
        availableRefs: [{ ref: "main" }],
        suggestedRefs: [{ ref: "codex@1.2.3" }, { ref: "v1.2.3" }],
      },
    });
  });

  it("includes repository NOT_FOUND details for missing repositories", () => {
    const payload = buildUnifiedSearchErrorPayload(
      new CodeNavigationTargetNotFoundError(
        "Repository not found or inaccessible",
        undefined,
        "https://github.com/acme/missing",
        "main",
      ),
    );

    expect(payload).toEqual({
      error: "Repository not found or inaccessible",
      code: "NOT_FOUND",
      retryable: false,
      details: {
        repoUrl: "https://github.com/acme/missing",
        requestedRef: "main",
      },
    });
  });
});

describe("buildUnifiedSearchStatusPayload", () => {
  it("builds a status payload for incomplete follow-up checks", () => {
    const payload = buildUnifiedSearchStatusPayload({
      state: "incomplete",
      completed: false,
      searchRef: "search-ref-123",
      progress: {
        searchRef: "search-ref-123",
        status: "INDEXING",
        targetsTotal: 1,
        targetsReady: 0,
        elapsedMs: 200,
        query: "router middleware",
        queryWarnings: [],
        sources: ["CODE"],
      },
    });

    expect(payload).toEqual({
      completed: false,
      searchRef: "search-ref-123",
      progress: {
        status: "INDEXING",
        targetsReady: 0,
        targetsTotal: 1,
        elapsedMs: 200,
        query: "router middleware",
        next: 'search_status search_ref="search-ref-123" wait_timeout_ms=30000',
      },
    });
    expect(payload).not.toHaveProperty("partialResults");
  });

  it("builds a completed status payload without fabricating the original request", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }

    const payload = buildUnifiedSearchStatusPayload(
      defaultUnifiedSearchOutcome,
    );

    expect(payload.completed).toBe(true);
    if (!payload.completed) {
      throw new Error("expected completed payload");
    }

    expect(payload.result).toEqual({
      query: {
        raw: "router middleware",
        sources: ["code"],
      },
      sources: ["code"],
      partialResults: false,
      hasMore: false,
      results: [
        expect.objectContaining({
          type: "repository_code",
          target: "npm:express@4.18.2",
        }),
      ],
    });
  });

  it("preserves structural search JSON for stored searchStatus builder", () => {
    const hits = structuralSearchJsonHits();
    const payload = buildUnifiedSearchStatusPayload(
      completedOutcomeWithHits(hits),
    );

    expect(payload.completed).toBe(true);
    expectStructuralSearchJsonPreserved(payload, hits);
  });

  it("preserves false on an incomplete status result", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }

    const payload = buildUnifiedSearchStatusPayload({
      state: "incomplete",
      completed: false,
      searchRef: "search-ref-interim",
      progress: {
        searchRef: "search-ref-interim",
        status: "INDEXING",
        targetsTotal: 1,
        targetsReady: 1,
        elapsedMs: 200,
        query: "router middleware",
        queryWarnings: [],
        sources: ["CODE"],
      },
      result: {
        ...defaultUnifiedSearchOutcome.result,
        partialResults: false,
      },
    });

    expect(payload.completed).toBe(false);
    if (payload.completed) throw new Error("expected incomplete payload");
    expect(payload.result?.partialResults).toBe(false);
  });

  it("preserves true on a completed status result", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }

    const payload = buildUnifiedSearchStatusPayload({
      ...defaultUnifiedSearchOutcome,
      result: {
        ...defaultUnifiedSearchOutcome.result,
        partialResults: true,
      },
    });

    expect(payload.completed).toBe(true);
    if (!payload.completed) throw new Error("expected completed payload");
    expect(payload.result.partialResults).toBe(true);
  });

  it("preserves partial results on incomplete status payloads", () => {
    if (defaultUnifiedSearchOutcome.state !== "completed") {
      throw new Error("expected completed outcome fixture");
    }

    const payload = buildUnifiedSearchStatusPayload({
      state: "incomplete",
      completed: false,
      searchRef: "search-ref-partial",
      progress: {
        searchRef: "search-ref-partial",
        status: "INDEXING",
        targetsTotal: 1,
        targetsReady: 1,
        elapsedMs: 200,
        query: "router middleware",
        queryWarnings: [],
        sources: ["CODE"],
      },
      result: {
        ...defaultUnifiedSearchOutcome.result,
        partialResults: true,
      },
    });

    expect(payload.completed).toBe(false);
    if (payload.completed) throw new Error("expected incomplete payload");
    expect(payload.result?.partialResults).toBe(true);
  });

  it.each(["DEFERRED", "FAILED", "TIMEOUT"] as const)(
    "replaces status polling for a terminal %s session",
    (status) => {
      const payload = buildUnifiedSearchStatusPayload({
        state: "incomplete",
        completed: false,
        searchRef: `search-ref-${status.toLowerCase()}`,
        progress: {
          searchRef: `search-ref-${status.toLowerCase()}`,
          status,
          targetsTotal: 1,
          targetsReady: 0,
          elapsedMs: 60_000,
          query: "router middleware",
          queryWarnings: [],
          sources: ["CODE"],
        },
      });
      if (payload.completed) throw new Error("expected incomplete payload");

      expect(payload.progress?.next).toBe("rerun search");
      expect(payload.progress?.next).not.toContain("search_status");
    },
  );
});

describe("internal action/public JSON boundary", () => {
  const privateHit = {
    type: "documentation_page",
    target: "npm:express",
    locator: {
      docsReadTarget: "https://docs.test/page",
      startLine: 503,
      endLine: 508,
    },
    readTarget: { target: "https://docs.test/page", selector: "router" },
    repositoryEvidence: null,
    documentationPreview: null,
  };
  const publicHit = {
    type: privateHit.type,
    target: privateHit.target,
    locator: privateHit.locator,
    repositoryEvidence: null,
    documentationPreview: null,
  };
  const progress = {
    status: "INDEXING",
    targetsReady: 0,
    targetsTotal: 1,
    elapsedMs: 5,
  };

  it("retains all current completed/incomplete search envelope fields", () => {
    const completed: UnifiedSearchCompletedPresentation = {
      query: { raw: "router" },
      completed: true,
      partialResults: false,
      hasMore: true,
      nextOffset: 11,
      results: [privateHit],
      searchRef: "retained",
      warnings: ["warning"],
      sourceStatus: [],
      evidenceNotice: "coverage note",
    };
    const incomplete: UnifiedSearchIncompletePresentation = {
      ...completed,
      completed: false,
      searchRef: "interim",
      progress,
    };
    for (const payload of [completed, incomplete])
      expect(projectUnifiedSearchSuccessPayload(payload)).toEqual({
        ...payload,
        results: [publicHit],
      });
  });

  it("retains all current completed/interim status envelope and result fields", () => {
    const result: UnifiedSearchStatusResultPresentation = {
      query: { raw: "router" },
      partialResults: true,
      warnings: ["warning"],
      sources: ["docs"],
      hasMore: true,
      nextOffset: 11,
      results: [privateHit],
      sourceStatus: [],
      evidenceNotice: "coverage note",
    };
    const completed = {
      completed: true as const,
      searchRef: "retained",
      result,
    };
    const incomplete = {
      completed: false as const,
      searchRef: "interim",
      progress,
      result,
      warnings: ["pending"],
    };
    for (const payload of [completed, incomplete])
      expect(projectUnifiedSearchStatusPayload(payload)).toEqual({
        ...payload,
        result: { ...result, results: [publicHit] },
      });
  });

  it("keeps absent incomplete result and partialResults fields omitted", () => {
    const status = {
      completed: false as const,
      searchRef: "pending",
      progress,
      warnings: [],
    };
    const search = {
      completed: false as const,
      query: { raw: "router" },
      hasMore: false,
      results: [],
      searchRef: "pending",
    };
    expect(projectUnifiedSearchStatusPayload(status)).toEqual(status);
    expect(projectUnifiedSearchStatusPayload(status)).not.toHaveProperty(
      "result",
    );
    expect(projectUnifiedSearchSuccessPayload(search)).toEqual(search);
    expect(projectUnifiedSearchSuccessPayload(search)).not.toHaveProperty(
      "partialResults",
    );
  });

  it.each(["completed", "incomplete"] as const)(
    "projects %s search and retained status without leaking descriptors",
    (state) => {
      if (defaultUnifiedSearchOutcome.state !== "completed")
        throw new Error("completed fixture required");
      const original = defaultUnifiedSearchOutcome.result.results[0]!;
      const readTarget = {
        target: "github:right/repo@served-sha",
        path: "root/right.ts",
        selector: "logical",
        startLine: 1,
        endLine: 900,
      };
      const result = {
        ...defaultUnifiedSearchOutcome.result,
        results: [{ ...original, readTarget }],
        page: { offset: 10, limit: 10, returned: 1, hasMore: true },
      };
      const outcome: UnifiedSearchOutcome =
        state === "completed"
          ? { state, completed: true, searchRef: "retained", result }
          : { state, completed: false, searchRef: "retained", result };
      const success = buildSuccessPresentation(
        {
          query: "router",
          targets: [{ registry: "NPM", packageName: "express" }],
        },
        "router",
        "router",
        outcome,
      );
      const status = buildStatusPresentation(outcome);
      expect(success.results[0]?.readTarget).toEqual(readTarget);
      expect(status.result?.results[0]?.readTarget).toEqual(readTarget);
      const publicSuccess = projectUnifiedSearchSuccessPayload(success);
      const publicStatus = projectUnifiedSearchStatusPayload(status);
      expect(publicSuccess.results[0]?.locator).toEqual(
        success.results[0]?.locator,
      );
      expect(publicStatus.result?.results[0]).toEqual(publicSuccess.results[0]);
      expect(publicSuccess.nextOffset).toBe(11);
      expect(publicStatus.result?.nextOffset).toBe(11);
      expect(publicSuccess.results[0]?.followUp).toBe(
        'read target="github:right/repo@served-sha" path="root/right.ts" selector="logical" start_line=1 end_line=300',
      );
      for (const json of [
        JSON.stringify(publicSuccess),
        JSON.stringify(publicStatus),
      ]) {
        for (const key of ["readTarget", "codeAction", "docAction"])
          expect(json).not.toContain(`"${key}":`);
      }
      expect(original.locator.filePath).toBe("lib/router/index.js");
    },
  );
});

it("appends correspondence to terminal lifecycle warnings without restoring retry hints", () => {
  const warnings = buildSourceStatusWarnings(
    [
      {
        source: "code",
        targetLabel: "maven:example:library@1.2.3",
        indexingStatus: "UNRESOLVABLE",
        note: "Requested source unavailable",
        targetResolution: {
          requested: {
            registry: "MAVEN",
            packageName: "example:library",
            version: "1.2.3",
          },
          resolvedRequested: {
            version: "1.2.3",
            gitRef: "v1.2.3",
            releaseCorrespondence: "unverified",
          },
          freshness: "indexing",
          availableVersions: [],
          availableRefs: [{ ref: "old-ref" }],
        },
      },
    ],
    { completed: true },
  );
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("Requested source unavailable");
  expect(warnings[0]).toContain(
    "Selected source: v1.2.3 (match to library@1.2.3 unconfirmed)",
  );
  expect(warnings[0]).not.toContain("old-ref");
});
