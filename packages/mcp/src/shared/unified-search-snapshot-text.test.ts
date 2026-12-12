import { describe, expect, it } from "bun:test";
import { projectUnifiedSearchPresentation } from "./unified-search-presentation.js";
import type { UnifiedSearchIncompletePresentation } from "./unified-search-response.js";
import { renderUnifiedSearchStatusText } from "./unified-search-status-text.js";
import { renderUnifiedSearchSuccess } from "./unified-search-text.js";

// Recorded dev provenance and first read action from anomalyco/opencode,
// 2026-10-01. No timestamps or commit-distance information was supplied;
// date cases add independent timestamps without changing that baseline identity.
const servedSha = "bbd72fb8b0bb6de580d2041a0150016227c63ac0";
const headSha = "0112a92c416f5ad833d96e7a8308441f0a875d94";
const repoUrl = "https://github.com/anomalyco/opencode";
const target = "github:anomalyco/opencode@HEAD";
const path =
  "packages/app/e2e/performance/timeline/session-timeline-benchmark.fixture.ts";

function snapshot(): UnifiedSearchIncompletePresentation {
  return {
    completed: false,
    query: { raw: "Session", sources: ["code"] },
    searchRef: "recorded-search",
    partialResults: false,
    hasMore: true,
    nextOffset: 3,
    progress: {
      status: "INDEXING",
      targetsReady: 1,
      targetsTotal: 1,
      elapsedMs: 100,
      indexingEstimates: [
        {
          kind: "REPOSITORY",
          repositoryUrl: repoUrl,
          commitSha: headSha,
          targets: [target],
          estimate: { lowerSeconds: 100, upperSeconds: 120 },
        },
      ],
    },
    evidenceNotice:
      "Results from commit: github:anomalyco/opencode@bbd72fb8b0bb6de580d2041a0150016227c63ac0 (indexed from ref HEAD; requested HEAD resolves to a different commit). Read the linked files now for code lookup; wait for HEAD only if its freshness matters. Indexing may change results and their order. For newer results, check search status while this search is running; after it ends, search again. For an exact version or Git ref, include it in the search target.",
    sourceStatus: [
      {
        source: "code",
        targetLabel: target,
        servedTarget: target,
        codeIndexState: "STALE",
        resultCount: 1,
        targetResolution: {
          requested: { kind: "repo_default_branch" },
          resolvedRequested: { repoUrl, gitRef: "HEAD", commitSha: headSha },
          served: { repoUrl, gitRef: "HEAD", commitSha: servedSha },
          freshness: "fallback_recent",
          freshnessReason: "requested_ref_indexing",
          availableVersions: [],
          availableRefs: [],
        },
      },
    ],
    results: [
      {
        type: "repository_code",
        target,
        title: "session",
        locator: {
          repoUrl,
          gitRef: servedSha,
          commitSha: servedSha,
          filePath: path,
          startLine: 480,
          endLine: 490,
        },
        readTarget: {
          target: "github:anomalyco/opencode@bbd72fb8",
          path,
          startLine: 480,
          endLine: 490,
        },
      },
    ],
  };
}

function both(
  payload: UnifiedSearchIncompletePresentation,
  syntax: "mcp" | "cli" = "mcp",
): string[] {
  const initial = renderUnifiedSearchSuccess(payload, { actionSyntax: syntax });
  const status = renderUnifiedSearchStatusText(
    {
      completed: false,
      searchRef: payload.searchRef,
      progress: payload.progress,
      result: {
        query: payload.query,
        partialResults: payload.partialResults ?? false,
        hasMore: payload.hasMore,
        nextOffset: payload.nextOffset,
        results: payload.results,
        sourceStatus: payload.sourceStatus,
        evidenceNotice: payload.evidenceNotice,
      },
    },
    { actionSyntax: syntax },
  );
  expect(status).toBe(initial);
  return [initial, status];
}

function resolution(payload: UnifiedSearchIncompletePresentation) {
  return payload.sourceStatus![0]!.targetResolution!;
}

describe("repository ref recovery", () => {
  function unresolved(
    available: string[],
    suggested: string[],
  ): UnifiedSearchIncompletePresentation {
    return {
      completed: false,
      query: { raw: "Session" },
      partialResults: false,
      searchRef: "recorded-search",
      hasMore: false,
      results: [],
      progress: {
        status: "INDEXING",
        targetsReady: 0,
        targetsTotal: 1,
        elapsedMs: 100,
      },
      sourceStatus: [
        {
          source: "code",
          targetLabel: "github:owner/repo@bad",
          codeIndexState: "UNRESOLVABLE",
          resultCount: 0,
          targetResolution: {
            availableVersions: [],
            availableRefs: available.map((ref) => ({ ref })),
            suggestedRefs: suggested.map((ref) => ({ ref })),
          },
        },
      ],
    };
  }

  it("keeps suggestions separate from indexed retries on CLI and MCP", () => {
    const payload = unresolved(
      ["main", "stable", "one", "two"],
      ["main", "two", "dev", "next", "test", "wip"],
    );
    for (const syntax of ["cli", "mcp"] as const) {
      for (const text of both(payload, syntax)) {
        const flat = text.replace(/\s+/g, " ");
        expect(flat).toContain(
          "Try: github:owner/repo@main (also indexed: stable, one (+1 more))",
        );
        expect(flat).toContain(
          "suggested refs (may need indexing): dev, next, test (+1 more)",
        );
      }
    }
  });

  it("counts each ref once even when version metadata differs", () => {
    const payload = unresolved(["main"], []);
    resolution(payload).suggestedRefs = [
      { ref: "release" },
      { ref: "release", version: "1" },
      { ref: "release", version: "2" },
      { ref: "next" },
    ];
    for (const text of both(payload)) {
      expect(text.replace(/\s+/g, " ")).toContain(
        "suggested refs (may need indexing): release, next",
      );
      expect(text).not.toContain("+1 more");
    }
  });

  it("finds a replayable indexed ref beyond the display limit", () => {
    const payload = unresolved(["tag#1", "tag#2", "tag#3", "main"], ["next"]);
    for (const text of both(payload)) {
      expect(text).toContain("Try: github:owner/repo@main");
      expect(text).not.toContain("Try: github:owner/repo@next");
    }
  });

  it("keeps ref evidence when neither list offers a replayable target", () => {
    for (const text of both(unresolved(["release#2"], ["release#3"]))) {
      const flat = text.replace(/\s+/g, " ");
      expect(flat).toContain("indexed: refs release#2");
      expect(flat).toContain("suggested refs (may need indexing): release#3");
      expect(flat).not.toContain("Try:");
    }
  });

  it("retains indexed evidence beside a suggestion when a timed-out search has an estimate", () => {
    const payload = unresolved(["release#2"], ["next"]);
    payload.progress!.status = "TIMEOUT";
    payload.progress!.indexingEstimates = [
      {
        kind: "REPOSITORY",
        repositoryUrl: "https://github.com/owner/repo",
        commitSha: headSha,
        targets: ["github:owner/repo@bad"],
        estimate: { lowerSeconds: 100, upperSeconds: 120 },
      },
    ];
    for (const text of both(payload)) {
      expect(text.match(/release#2/g)).toHaveLength(1);
      expect(text.replace(/\s+/g, " ")).toContain(
        "Try: github:owner/repo@next (may need indexing)",
      );
    }
  });

  it("tries a suggestion when the indexed ref cannot be replayed", () => {
    const payload = unresolved(["release#2"], ["release#3", "next"]);
    for (const text of both(payload)) {
      expect(text.replace(/\s+/g, " ")).toContain(
        "Try: github:owner/repo@next (may need indexing)",
      );
      expect(text).not.toContain("Try: github:owner/repo@release#");
      expect(text).toContain("indexed: refs release#2");
    }
  });

  it("bounds suggestion-only retries without claiming any are indexed", () => {
    for (const text of both(unresolved([], ["dev", "next", "test", "wip"]))) {
      expect(text.replace(/\s+/g, " ")).toContain(
        "Try: github:owner/repo@dev (may need indexing). Also suggested: next, test (+1 more)",
      );
      expect(text).not.toContain("also indexed");
    }
  });

  it("qualifies a suggestion even when it is the only replayable target", () => {
    for (const text of both(unresolved([], ["feature/a@b"]))) {
      expect(text.replace(/\s+/g, " ")).toContain(
        "Try: github:owner/repo@feature/a@b (may need indexing)",
      );
      expect(text).not.toContain("also indexed");
    }
  });
});

describe("snapshot search text received by agents", () => {
  it.each(["PENDING", "INDEXING"])(
    "discloses the searched commit while same-snapshot work is %s",
    (state) => {
      const payload = snapshot();
      payload.sourceStatus![0]!.codeIndexState = state;
      resolution(payload).freshness = "current";
      resolution(payload).freshnessReason = "exact_current";
      resolution(payload).resolvedRequested!.commitSha = servedSha;
      payload.progress!.indexingEstimates = undefined;
      payload.evidenceNotice = undefined;
      expect(
        projectUnifiedSearchPresentation(payload).targetGroups.flatMap(
          (group) => group.trustLimits,
        ),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "repository_snapshot",
            commitTarget: "github:anomalyco/opencode@bbd72fb8",
            requestedCommitDiffers: false,
            priorHead: false,
          }),
        ]),
      );
      for (const syntax of ["cli", "mcp"] as const) {
        for (const text of both(payload, syntax)) {
          expect(text).toContain("Sources:");
          expect(text).toContain("github:anomalyco/opencode@bbd72fb8");
          expect(text).not.toContain("older snapshot");
          expect(text).not.toContain("If you need current HEAD");
        }
      }
    },
  );

  it.each([
    ["2026-09-01T23:59:59Z", "2026-10-05T00:00:01Z"],
    ["2026-09-01T23:59:59Z", null],
    [null, "2026-10-05T00:00:01Z"],
    [null, null],
    [undefined, undefined],
    ["2099-12-31T23:59:59Z", "2000-01-01T00:00:00Z"],
  ])(
    "attributes independent UTC dates (%s / %s) without changing actions",
    (servedDate, requestedDate) => {
      const payload = snapshot();
      const baseline = projectUnifiedSearchPresentation(payload);
      const readTarget = structuredClone(payload.results[0]!.readTarget);
      resolution(payload).served!.committedAt = servedDate ?? undefined;
      resolution(payload).resolvedRequested!.committedAt =
        requestedDate ?? undefined;
      const dated = projectUnifiedSearchPresentation(payload);
      expect(dated.action).toEqual(baseline.action);
      expect(dated.lifecycle).toEqual(baseline.lifecycle);
      expect(dated.availability).toEqual(baseline.availability);
      expect(payload.results[0]!.readTarget).toEqual(readTarget);
      for (const syntax of ["mcp", "cli"] as const) {
        const text = both(payload, syntax)[0]!.replace(/\s+/g, " ");
        expect(text).toContain(
          `github:anomalyco/opencode@bbd72fb8 (${servedDate ? `committed ${servedDate.slice(0, 10)}, ` : ""}indexed from ref HEAD, older snapshot)`,
        );
        expect(text).toContain(
          `github:anomalyco/opencode@0112a92c (indexing, estimated total: 100-120s${requestedDate ? `, committed ${requestedDate.slice(0, 10)}` : ""}, observed HEAD)`,
        );
        expect(text.match(/committed \d{4}-\d{2}-\d{2}/g) ?? []).toHaveLength(
          Number(Boolean(servedDate)) + Number(Boolean(requestedDate)),
        );
        expect(text).toContain("Read:");
        expect(text).toContain("For the latest repository version");
        expect(text).not.toContain("T23:");
        expect(text).not.toContain("unknown date");
        expect(text).not.toContain("days ago");
      }
    },
  );

  it("keeps date punctuation clean without a historical ref", () => {
    const payload = snapshot();
    resolution(payload).served!.gitRef = undefined;
    resolution(payload).served!.committedAt = "2026-09-01T12:00:00Z";
    expect(both(payload)[0]).toContain(
      "github:anomalyco/opencode@bbd72fb8 (committed 2026-09-01, older",
    );
  });

  it.each([null, "2026-09-01T00:00:00Z"])(
    "does not borrow requested date for same-SHA provisional evidence (%s)",
    (servedDate) => {
      const payload = snapshot();
      resolution(payload).resolvedRequested!.commitSha = servedSha;
      resolution(payload).resolvedRequested!.committedAt =
        "2026-10-05T00:00:00Z";
      resolution(payload).served!.committedAt = servedDate ?? undefined;
      resolution(payload).freshness = "provisional";
      payload.sourceStatus![0]!.codeIndexState = "PROVISIONAL";
      for (const text of both(payload)) {
        const sourceSection = text.split("Preparing:")[0]!;
        expect(sourceSection).not.toContain("2026-10-05");
        expect(text).not.toContain("different commit");
        expect(text).not.toContain("For the latest repository version");
        expect(text).toContain("\nRead:\n");
        if (servedDate) expect(text).toContain("committed 2026-09-01");
        else expect(sourceSection).not.toContain("committed");
      }
    },
  );

  it.each(["2000-01-01T00:00:00Z", "2099-12-31T00:00:00Z"])(
    "keeps healthy current evidence compact and wait-free despite date %s",
    (date) => {
      const payload = snapshot();
      payload.evidenceNotice = undefined;
      payload.progress!.status = "COMPLETED";
      payload.sourceStatus![0]!.codeIndexState = "CURRENT";
      resolution(payload).freshness = "current";
      resolution(payload).freshnessReason = "exact_current";
      resolution(payload).resolvedRequested!.commitSha = servedSha;
      const completed = {
        ...payload,
        completed: true as const,
        partialResults: false,
      };
      const baseline = renderUnifiedSearchSuccess(completed);
      resolution(payload).served!.committedAt = date;
      resolution(payload).resolvedRequested!.committedAt = date;
      const text = renderUnifiedSearchSuccess(completed);
      expect(text).not.toBe(baseline);
      expect(text).not.toContain("wait");
      expect(text).toContain(`committed ${date.slice(0, 10)}`);
    },
  );

  it.each(["mcp", "cli"] as const)(
    "reads the served snapshot before optional HEAD waiting: %s",
    (syntax) => {
      for (const text of both(snapshot(), syntax)) {
        expect(text).toContain("github:anomalyco/opencode@bbd72fb8");
        expect(text).toContain("indexed from ref HEAD");
        expect(text.replace(/\s+/g, " ")).toContain(
          "github:anomalyco/opencode@0112a92c",
        );
        expect(text.replace(/\s+/g, " ")).toContain("observed HEAD");
        expect(text).toContain(syntax === "mcp" ? "offset=3" : "--offset 3");
        expect(text).toContain("Found 1");
        expect(text).not.toContain("partial result");
        expect(text).toContain("\nRead:\n");
        const read =
          syntax === "mcp"
            ? `read target="github:anomalyco/opencode@bbd72fb8" path="${path}" start_line=480 end_line=490`
            : `githits read 'github:anomalyco/opencode@bbd72fb8' '${path}' --lines 480-490`;
        expect(text).toContain(read);
        expect(text.indexOf(read)).toBeLessThan(
          text.indexOf("For the latest repository version"),
        );
        expect(text).toContain(
          syntax === "mcp"
            ? 'search_status search_ref="recorded-search" wait_timeout_ms=120000'
            : "githits search-status recorded-search --wait 120000",
        );
        expect(text).not.toContain("Follow-up:\n  search_status");
        expect(text).not.toContain("Follow-up:\n  githits search-status");
        expect(text).toContain(
          "For a specific ref, search github:anomalyco/opencode@<ref>.",
        );
        expect(text).not.toContain("Results from commit:"); // No duplicated backend notice.
        expect(text).toContain("older snapshot");
      }
    },
  );

  it.each([
    ["https://github.com/anomalyco/opencode", "github:anomalyco/opencode"],
    ["https://codeberg.org/owner/project", "codeberg:owner/project"],
    [
      "https://gitlab.com/group/subgroup/project",
      "gitlab:group/subgroup/project",
    ],
  ])(
    "uses the repository's own name in specific-ref advice: %s",
    (url, base) => {
      const payload = snapshot();
      const label = `${base}@HEAD`;
      payload.sourceStatus![0]!.targetLabel = label;
      payload.sourceStatus![0]!.servedTarget = label;
      resolution(payload).served!.repoUrl = url;
      payload.results[0]!.target = label;
      payload.results[0]!.locator.repoUrl = url;
      for (const text of both(payload)) {
        expect(text.replace(/\s+/g, " ")).toContain(
          `For a specific ref, search ${base}@<ref>.`,
        );
        expect(text).not.toContain("target@ref");
        expect(text).not.toContain("target@version");
      }
    },
  );

  it("does not offer a read when no hit supplies a read target", () => {
    const payload = snapshot();
    payload.results[0]!.readTarget = undefined;
    for (const text of both(payload)) {
      expect(text).toContain("Use the results above.");
      expect(text).not.toContain("read for details:");
      expect(text.split("\n\nRead:")[0]).not.toContain("read target=");
      expect(text).toContain("For the latest repository version");
    }
  });

  it.each(["main", "other-branch", "HEAD", undefined, servedSha] as const)(
    "labels the historical indexing ref accurately: %s",
    (ref) => {
      const payload = snapshot();
      resolution(payload).served!.gitRef = ref;
      for (const text of both(payload)) {
        if (ref && ref !== servedSha)
          expect(text.replace(/\s+/g, " ")).toContain(
            `indexed from ref ${ref}`,
          );
        else expect(text).not.toContain("indexed from ref");
        expect(text).not.toContain("same branch");
      }
    },
  );

  it.each(["repo_head", "repo_default_branch"])(
    "uses structured intent, not notice wording: %s",
    (kind) => {
      const payload = snapshot();
      payload.evidenceNotice = "An unrelated notice with no HEAD keyword.";
      resolution(payload).requested = {
        kind,
        gitRef: kind === "repo_head" ? "HEAD" : undefined,
      };
      resolution(payload).resolvedRequested!.gitRef = undefined;
      const text = both(payload)[0]!;
      expect(text).toContain("For the latest repository version");
      expect(text.replace(/\s+/g, " ")).toContain("observed HEAD");
    },
  );

  it.each(["repo_branch", "repo_tag", "repo_commit"])(
    "keeps explicit %s distinct from HEAD",
    (kind) => {
      const payload = snapshot();
      const ref = kind === "repo_commit" ? headSha : "v1";
      resolution(payload).requested = { kind, gitRef: ref };
      resolution(payload).resolvedRequested!.gitRef = ref;
      for (const text of both(payload)) {
        expect(text).not.toContain("For the latest repository version");
        expect(text).not.toContain("HEAD is indexing");
        expect(text.replace(/\s+/g, " ")).toContain(
          "github:anomalyco/opencode@0112a92c (indexing, estimated total: 100-120s)",
        );
        expect(text).toContain("For newer results");
      }
    },
  );

  it.each(["current", "provisional", "fallback_recent"])(
    "does not call a same-SHA %s refresh an older commit",
    (freshness) => {
      const payload = snapshot();
      resolution(payload).resolvedRequested!.commitSha = servedSha;
      resolution(payload).freshness = freshness;
      payload.sourceStatus![0]!.codeIndexState = "PROVISIONAL";
      for (const text of both(payload)) {
        expect(text).toContain("Sources:");
        expect(text).not.toContain("different commit");
        if (freshness === "fallback_recent")
          expect(text).toContain("older snapshot");
        else expect(text).not.toContain("older snapshot");
        expect(text).not.toContain("For the latest repository version");
      }
    },
  );

  it("does not prove prior HEAD when either commit SHA is missing", () => {
    for (const missing of ["served", "resolvedRequested"] as const) {
      const payload = snapshot();
      resolution(payload)[missing]!.commitSha = undefined;
      resolution(payload).resolvedRequested!.committedAt =
        "2026-10-05T00:00:00Z";
      if (missing === "resolvedRequested")
        expect(both(payload)[0]).not.toContain("2026-10-05");
      expect(both(payload)[0]).not.toContain(
        "For the latest repository version",
      );
    }
  });

  it("waits when no hits are returned, without treating source counts as evidence", () => {
    const payload = snapshot();
    payload.results = [];
    resolution(payload).served!.committedAt = "2026-09-01T00:00:00Z";
    for (const text of both(payload)) {
      expect(text).toContain("No results on this page.");
      expect(text).toContain(
        'search_status search_ref="recorded-search" wait_timeout_ms=120000',
      );
      expect(text.split("\n\nRead:")[0]).not.toContain("read target=");
      expect(text).not.toContain("Sources:");
      expect(text).not.toContain("older snapshot");
    }
    resolution(payload).served = undefined;
    resolution(payload).freshness = "indexing";
    expect(both(payload)[0]).not.toContain("commit:");
  });

  it.each(["INDEXING", "COMPLETED", "DEFERRED", "TIMEOUT", "FAILED"])(
    "discloses the searched commit for zero-hit %s pairs without use advice",
    (status) => {
      const payload = snapshot();
      payload.results = [];
      payload.sourceStatus![0]!.resultCount = 0;
      resolution(payload).served!.committedAt = "2026-09-01T00:00:00Z";
      payload.progress!.status = status;
      for (const text of both(payload)) {
        expect(text).toContain("github:anomalyco/opencode@bbd72fb8");
        expect(text.replace(/\s+/g, " ")).toContain(
          "github:anomalyco/opencode@0112a92c",
        );
        expect(text.replace(/\s+/g, " ")).toContain("observed HEAD");
        expect(text.replace(/\s+/g, " ")).toContain(
          status === "INDEXING"
            ? "(indexing, estimated"
            : "(indexing at last check, estimated",
        );
        expect(text).toContain("committed 2026-09-01");
        expect(text).not.toContain("\nRead:\n");
        expect(text.split("\n\nRead:")[0]).not.toContain("read target=");
        expect(text).not.toContain("For the latest repository version");
        if (status === "INDEXING") expect(text).toContain("search_status");
        else {
          expect(text).toContain("Search again later");
          expect(text).not.toContain("search_status");
        }
      }
    },
  );

  it("does not disclose served evidence for a withheld zero-hit pair", () => {
    const payload = snapshot();
    payload.results = [];
    payload.sourceStatus![0]!.resultCount = 0;
    payload.sourceStatus![0]!.codeIndexState = "PENDING";
    // Withheld pairs clear served provenance; do not manufacture it.
    resolution(payload).served = undefined;
    resolution(payload).resolvedRequested!.committedAt = "2026-10-05T00:00:00Z";
    for (const text of both(payload)) {
      expect(text).not.toContain("Sources:");
      expect(text).toContain("committed 2026-10-05");
      expect(text).not.toContain("committed 2026-09-01");
    }
  });

  it("attributes bare request labels alongside a historical served HEAD alias", () => {
    const payload = snapshot();
    const bareTarget = "github:anomalyco/opencode";
    payload.sourceStatus![0]!.targetLabel = bareTarget;
    payload.results[0]!.target = bareTarget;
    payload.results[0]!.servedTarget = target;
    for (const text of both(payload)) {
      expect(text).toContain("github:anomalyco/opencode@bbd72fb8");
      expect(text).toContain("For the latest repository version");
    }
  });

  it.each([0, undefined, 1])(
    "does not borrow another target's same-repo/commit hits (source count=%s)",
    (resultCount) => {
      const payload = snapshot();
      payload.sourceStatus![0]!.resultCount = resultCount;
      const explicitTarget = `github:anomalyco/opencode@${servedSha}`;
      payload.results[0]!.target = explicitTarget;
      payload.results[0]!.servedTarget = target; // Historical alias is not attribution.
      payload.sourceStatus!.push({
        source: "code",
        targetLabel: explicitTarget,
        resultCount: 1,
        codeIndexState: "CURRENT",
        targetResolution: {
          requested: { kind: "repo_commit", gitRef: servedSha },
          resolvedRequested: {
            repoUrl,
            gitRef: servedSha,
            commitSha: servedSha,
          },
          served: { repoUrl, gitRef: "HEAD", commitSha: servedSha },
          freshness: "current",
          availableVersions: [],
          availableRefs: [],
        },
      });
      for (const text of both(payload)) {
        if (resultCount === 0) {
          expect(
            projectUnifiedSearchPresentation(payload).provenance[0]!.sources,
          ).toHaveLength(0); // Zero-hit scopes retain resolution, not a Sources row.
          expect(text.replace(/\s+/g, " ")).toContain(
            "github:anomalyco/opencode@0112a92c",
          );
        } else {
          expect(
            projectUnifiedSearchPresentation(payload).provenance[0]!.sources,
          ).toHaveLength(0);
        }
        expect(text).not.toContain("For the latest repository version");
        expect(text).toContain("\nRead:\n");
        expect(text).toContain(explicitTarget);
      }
    },
  );

  it("preserves withheld pairs and mixed docs readiness alongside usable hits", () => {
    const payload = snapshot();
    payload.partialResults = true;
    payload.progress!.targetsReady = 1;
    payload.progress!.targetsTotal = 2;
    payload.sourceStatus!.push({
      source: "docs",
      targetLabel: "site:example.com",
      indexingStatus: "PENDING",
      resultCount: 0,
    });
    for (const text of both(payload)) {
      expect(text).toContain("Found 1 code result.");
      expect(text).not.toContain("1/2 ready");
      expect(text).toContain("site:example.com docs");
      expect(text).toContain("indexing: site:example.com docs");
      expect(text).toContain("\nRead:\n");
    }
  });

  it.each(["COMPLETED", "DEFERRED", "TIMEOUT", "FAILED"])(
    "never polls stored terminal %s results",
    (status) => {
      const payload = snapshot();
      payload.progress!.status = status;
      resolution(payload).served!.committedAt = "2026-09-01T00:00:00Z";
      for (const text of both(payload)) {
        expect(text).toContain("\nRead:\n");
        expect(text).toContain("committed 2026-09-01");
        expect(text).toContain("search again");
        expect(text).not.toContain("search_status");
      }
      const text = renderUnifiedSearchStatusText({
        completed: true,
        searchRef: payload.searchRef,
        result: {
          partialResults: false,
          hasMore: false,
          results: payload.results,
          sourceStatus: payload.sourceStatus,
          evidenceNotice: payload.evidenceNotice,
        },
      });
      expect(text).not.toContain("search_status");
    },
  );
  it("shared rows show actual coalesced work separately from observed requested HEAD", () => {
    const payload = snapshot();
    resolution(payload).resolvedRequested!.committedAt = "2026-10-05T00:00:00Z";
    payload.progress!.indexingEstimates![0]!.commitSha = "c".repeat(40);
    for (const text of both(payload)) {
      const flat = text.replace(/\s+/g, " ");
      expect(flat).toContain(
        "github:anomalyco/opencode@cccccccc (indexing, estimated total: 100-120s)",
      );
      expect(flat).toContain(
        "Requested: github:anomalyco/opencode@0112a92c (committed 2026-10-05, observed HEAD)",
      );
      const prep = flat.split("Preparing:")[1]!.split("Requested:")[0]!;
      expect(prep).not.toContain("observed HEAD");
      expect(prep).not.toContain("committed");
      expect(text).toContain("\nRead:\n");
    }
  });
  it("shared rows never join requested dates or HEAD across raw repository identities", () => {
    const payload = snapshot();
    resolution(payload).resolvedRequested!.repoUrl = `${repoUrl}.git`;
    resolution(payload).resolvedRequested!.committedAt = "2026-10-05T00:00:00Z";
    const flat = both(payload)[0]!.replace(/\s+/g, " ");
    const preparation = flat.split("Preparing:")[1]!.split("Requested:")[0]!;
    expect(preparation).not.toContain("observed HEAD");
    expect(preparation).not.toContain("committed");
    expect(flat).toContain("Requested:");
    expect(flat).toContain("committed 2026-10-05");
  });
  it("shared rows require the hit repository as well as its full SHA", () => {
    const payload = snapshot();
    payload.results[0]!.locator.repoUrl = "https://github.com/other/project";
    const presentation = projectUnifiedSearchPresentation(payload);
    expect(presentation.provenance[0]!.sources).toHaveLength(0);
    for (const text of both(payload)) {
      expect(text).not.toContain("Sources:");
      expect(text).not.toContain("For the latest repository version");
    }
  });
  it("shared rows keep a same-SHA provisional artifact without inventing work", () => {
    const payload = snapshot();
    payload.progress!.indexingEstimates = [];
    resolution(payload).freshness = "provisional";
    resolution(payload).resolvedRequested!.commitSha = servedSha;
    payload.sourceStatus![0]!.codeIndexState = "PROVISIONAL";
    for (const text of both(payload)) {
      expect(text).toContain("provisional");
      expect(text).not.toContain("Preparing:");
      expect(text).not.toContain("observed HEAD");
      expect(text).not.toContain("For the latest repository version");
    }
  });
});

describe("requested indexing explanation without matching estimates", () => {
  it.each(["absent", "empty", "unmatched"])(
    "preserves requested-ref indexing for %s estimates on CLI and MCP initial/status",
    (estimates) => {
      const payload = snapshot();
      resolution(payload).resolvedRequested!.committedAt =
        "2026-10-05T00:00:00Z";
      if (estimates === "absent")
        payload.progress!.indexingEstimates = undefined;
      else if (estimates === "empty") payload.progress!.indexingEstimates = [];
      else payload.progress!.indexingEstimates![0]!.commitSha = "c".repeat(40);
      for (const syntax of ["cli", "mcp"] as const) {
        for (const text of both(payload, syntax)) {
          const flat = text.replace(/\s+/g, " ");
          expect(flat).toContain(
            "Requested: github:anomalyco/opencode@0112a92c (committed 2026-10-05, observed HEAD)",
          );
          expect(flat).toContain("Requested ref is being indexed.");
          expect(text).not.toContain("requested_ref_indexing");
          expect(text).not.toContain("\nHEAD)");
          expect(text).toContain("\nRead:\n");
          if (estimates === "unmatched") {
            expect(flat).toContain(
              "github:anomalyco/opencode@cccccccc (indexing, estimated total: 100-120s)",
            );
            expect(flat).not.toContain(
              "github:anomalyco/opencode@0112a92c (indexing",
            );
          } else expect(text).not.toContain("Preparing:");
        }
      }
    },
  );
  it("qualifies a terminal retained explanation as historical", () => {
    const payload = snapshot();
    payload.progress!.indexingEstimates = [];
    payload.progress!.status = "COMPLETED";
    const text = renderUnifiedSearchStatusText({
      completed: false,
      searchRef: payload.searchRef,
      progress: payload.progress,
      result: {
        query: payload.query,
        partialResults: false,
        hasMore: payload.hasMore,
        nextOffset: payload.nextOffset,
        results: payload.results,
        sourceStatus: payload.sourceStatus,
      },
    });
    expect(text).toContain("Requested ref was being indexed when observed.");
    expect(text).not.toContain("Requested ref is being indexed.");
  });
});

describe("indexed alternatives in matching preparation rows", () => {
  it("keeps indexed alternatives with the exact pending request in initial and status text", () => {
    const payload = snapshot();
    const request = "npm:express@1.0.5";
    payload.results = [];
    payload.sourceStatus = [];
    payload.progress!.targets = [
      {
        requested: request,
        freshness: "indexing",
        availableVersions: [{ version: "1.0.4", ref: "v1.0.4" }],
        availableRefs: [{ ref: "HEAD" }],
        suggestedRefs: [{ ref: "unindexed-branch" }],
      },
    ];
    payload.progress!.indexingEstimates![0]!.targets = [request];
    for (const syntax of ["cli", "mcp"] as const)
      for (const text of both(payload, syntax)) {
        expect(text).toContain(
          "    Requested: npm:express@1.0.5\n    Indexed alternatives: versions 1.0.4, refs HEAD",
        );
        expect(text).not.toContain(
          "Indexed alternatives: versions 1.0.4, refs HEAD, suggested",
        );
        expect(text).toContain(
          "suggested refs (may need indexing): unindexed-branch",
        );
        expect(text).not.toContain("indexed: suggested refs");
      }
  });
  it("does not move another request's alternatives under a coalesced job", () => {
    const payload = snapshot();
    payload.results = [];
    payload.sourceStatus = [];
    payload.progress!.targets = [
      {
        requested: "npm:express@1.0.5",
        freshness: "indexing",
        availableVersions: [{ version: "1.0.4", ref: "v1.0.4" }],
      },
    ];
    for (const text of both(payload)) {
      expect(text).not.toContain("    Indexed alternatives:");
      expect(text).toContain("indexed: versions 1.0.4");
    }
  });
});
