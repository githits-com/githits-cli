import { describe, expect, it, mock } from "bun:test";
import {
  MalformedPackageIntelligenceResponseError,
  PackageIntelligenceServiceImpl,
  type PackageUpgradeReviewParams,
  packageUpgradeReviewQuery,
  packageUpgradeSummaryQuery,
} from "./package-intelligence-service.js";
import { abortDuringRequest, createMockTokenProvider } from "./test-helpers.js";

const identity = {
  registry: "NPM",
  name: "express",
  currentVersion: "0.0.0",
  targetVersion: "1.0.0",
} as const;
function statement(position: number, tier = "MUST_ACT", ambiguous = false) {
  return {
    version: "1.0.0",
    position,
    sourceIndex: 0,
    commits: null,
    sourcePosition: position + 1,
    heading: null,
    source: "RELEASES",
    url: "https://example.com/notes",
    text: `Statement ${position}`,
    textTruncated: false,
    fullText: `Full statement ${position}`,
    context: null,
    classification: {
      tier,
      ambiguous,
      kind: null,
      tierConfidence: 0.1,
      kindConfidence: null,
      model: "jev",
      formulation: "v3",
    },
  };
}
function coverage(total: number) {
  return [
    {
      version: "1.0.0",
      status: "CLASSIFIED",
      generation: null,
      statementsTotal: total,
      statementsAssessed: total,
      statementsNotAssessed: 0,
      statementsNoImpact: 0,
      statementsUnclassified: 0,
    },
  ];
}
function evidence(total = 101) {
  return {
    items: Array.from({ length: total }, (_, i) => statement(i)),
    coverage: coverage(total),
    totalCount: total,
    matchingCount: total,
  };
}
function review(statements = evidence()) {
  return {
    ...identity,
    latestVersion: null,
    versionDelta: "MAJOR",
    unknowns: [],
    security: {
      current: null,
      target: null,
      added: [],
      removed: [],
      notAddressed: [],
      fixed: [],
      introduced: [],
      unchanged: [],
    },
    changelog: {
      statements,
      riskCoverage: {
        versionsClassified: 1,
        versionsNotAssessed: 0,
        versionsWithoutNotes: 0,
        versionsUnparseable: 0,
        unitsNoImpact: 0,
        itemsMustActConfident: statements.totalCount,
        itemsMustActAmbiguous: 0,
        itemsShouldKnowConfident: 0,
        itemsShouldKnowAmbiguous: 0,
        itemsUnclassified: 0,
      },
      entries: [],
      sampledEntries: [],
      totalEntries: 1,
      totalEntriesWithBodies: 1,
      truncated: true,
      hasReleaseNoteBodies: true,
    },
  };
}
const summary = {
  total: 1,
  withUnknowns: 0,
  withAddedAdvisories: 0,
  withDirectDependencyChanges: 0,
  withTransitiveVulnerabilityAdditions: 0,
};
function initial(
  reviews: (Omit<ReturnType<typeof review>, keyof typeof identity> & {
    registry: string;
    name: string;
    currentVersion: string;
    targetVersion: string;
  })[] = [review()],
) {
  return {
    data: {
      packageUpgradeReview: {
        summary: { ...summary, total: reviews.length },
        reviews,
      },
    },
  };
}
interface Cancellation {
  controller: AbortController;
  reason: unknown;
}
function setup(
  responses: unknown[],
  changes: Partial<PackageUpgradeReviewParams> = {},
  cancel?: Cancellation,
) {
  const requests: {
    query: string;
    variables: Record<string, unknown> & {
      packages: PackageUpgradeReviewParams["packages"];
    };
  }[] = [];
  const fetchFn = mock(
    async (_: unknown, init?: RequestInit): Promise<Response> => {
      requests.push(JSON.parse(String(init?.body)));
      if (cancel) {
        return abortDuringRequest(cancel.controller, cancel.reason, init);
      }
      return new Response(JSON.stringify(responses[requests.length - 1]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  );
  const service = new PackageIntelligenceServiceImpl(
    "https://example.test",
    createMockTokenProvider(),
    fetchFn as unknown as typeof fetch,
  );
  const params: PackageUpgradeReviewParams = {
    packages: [identity],
    includeTransitiveSecurity: true,
    includeDependencyIssues: true,
    changelogLimit: 20,
    changesSelection: "focused",
    changelogView: "json",
    ...changes,
  };
  return {
    requests,
    fetchFn,
    compact: () => service.packageUpgradeSummary(params),
    run: () =>
      service.packageUpgradeReview(
        params,
        ...(cancel ? [{ signal: cancel.controller.signal }] : []),
      ),
  };
}

describe("complete upgrade statement retrieval", () => {
  for (const filtered of [false, true]) {
    it(`accepts generated statements with matching counters, filtered=${filtered}`, async () => {
      const body = initial([review(evidence(1))]);
      const r = body.data.packageUpgradeReview.reviews[0]!;
      const item = r.changelog.statements.items[0]!;
      Object.assign(item, {
        source: "GENERATED",
        url: null,
        heading: null,
        commits: [
          {
            sha: "abcdef0123456789",
            url: "https://example.com/commit/abcdef0123456789",
          },
        ],
      });
      Reflect.set(item.classification, "tierConfidence", null);
      const generation = {
        status: "GENERATED",
        reason: null,
      };
      Object.assign(r.changelog.statements.coverage[0]!, {
        status: "WITHOUT_NOTES",
        generation,
      });
      Object.assign(r.changelog.riskCoverage, {
        versionsClassified: 0,
        versionsWithoutNotes: 1,
      });
      const changes: Partial<PackageUpgradeReviewParams> = {
        changesSelection: filtered ? "actionable" : "all",
      };
      const result = await setup([body], changes).run();
      expect(
        result.reviews[0]?.changelog.statements?.coverage[0],
      ).toMatchObject({
        status: "WITHOUT_NOTES",
        generation,
      });
      expect(result.reviews[0]?.changelog.statements?.items[0]).toMatchObject({
        source: "GENERATED",
        commits: Reflect.get(item, "commits"),
        classification: { ambiguous: false },
      });
      r.changelog.riskCoverage.itemsMustActConfident = 0;
      await expect(setup([body], changes).run()).rejects.toThrow(
        "disagrees with whole-range counters",
      );
    });
  }
  for (const enabled of [true, false])
    it(`preserves initial security variables and minimal projection when enabled=${enabled}`, async () => {
      const { run, requests } = setup([initial([review(evidence(1))])], {
        minSeverity: 7,
        changelogLimit: 12,
        includeTransitiveSecurity: enabled,
        includeDependencyIssues: enabled,
      });
      await run();
      expect(requests[0]?.variables).toMatchObject({
        packages: [identity],
        minSeverity: 7,
        changelogLimit: 12,
        includeTransitiveSecurity: enabled,
        includeDependencyIssues: enabled,
      });
      const query = requests[0]!.query;
      expect(query).toContain(
        "dependencyIssues @include(if: $includeDependencyIssues)",
      );
      expect(query).toContain(
        "transitive @include(if: $includeTransitiveSecurity)",
      );
      for (const field of [
        "duplicateIds",
        "matchedAffectedVersionRanges",
        "affectsInspectedVersion",
        "affectedVersionRangesCount",
        "affectedVersionRangesTruncated",
      ])
        expect(query).not.toContain(field);
    });
  it("preserves added security advisory mapping", async () => {
    const body = initial([review(evidence(1))]);
    const advisory = {
      id: "GHSA-added",
      aliases: ["CVE-added"],
      summary: "Observed advisory",
      severity: 7.5,
      severityLabel: "HIGH",
      fixedIn: ["2.0.0"],
      isMalicious: false,
    };
    Reflect.set(body.data.packageUpgradeReview.reviews[0]!.security, "added", [
      advisory,
    ]);
    const result = await setup([body]).run();
    expect(result.reviews[0]!.security.added).toEqual([advisory]);
  });
  for (const field of ["security", "versionDelta"])
    it(`keeps strict aggregate review validation for ${field}`, async () => {
      const body = initial([review(evidence(1))]);
      Reflect.deleteProperty(body.data.packageUpgradeReview.reviews[0]!, field);
      await expect(setup([body]).run()).rejects.toThrow(
        MalformedPackageIntelligenceResponseError,
      );
    });
  it("rejects null selected fullText", async () => {
    const body = initial([review(evidence(1))]);
    Reflect.set(
      body.data.packageUpgradeReview.reviews[0]!.changelog.statements.items[0]!,
      "fullText",
      null,
    );
    await expect(setup([body]).run()).rejects.toThrow(
      MalformedPackageIntelligenceResponseError,
    );
  });
  it("passes through backend validation above the public batch maximum", async () => {
    const { run, requests } = setup(
      [
        {
          errors: [
            {
              message: "packages must contain at most 30 upgrades",
              extensions: { code: "VALIDATION_ERROR" },
            },
          ],
        },
      ],
      {
        packages: Array.from({ length: 31 }, () => ({ ...identity })),
      },
    );
    await expect(run()).rejects.toThrow(
      "packages must contain at most 30 upgrades",
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]!.variables.packages).toHaveLength(31);
  });
  it("aborts the aggregate request when the caller cancels", async () => {
    const controller = new AbortController();
    const reason = new Error("caller cancelled");
    const { run, requests, fetchFn } = setup([], {}, { controller, reason });
    await expect(run()).rejects.toBe(reason);
    expect(requests).toHaveLength(1);
    expect(fetchFn.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it("retains arbitrary tier filters for direct service callers", async () => {
    const { run, requests } = setup([initial()], {
      changesSelection: undefined,
      statementTiers: ["SHOULD_KNOW"],
    });
    expect((await run()).reviews[0]?.changelog.statements).toMatchObject({
      totalCount: 101,
      matchingCount: 0,
      items: [],
    });
    expect(requests[0]?.variables.selection).toBe("ALL");
  });
  for (const count of [1, 3, 30])
    it(`aggregate keeps ${count} packages in one request`, async () => {
      const base = review();
      const reviews = Array.from({ length: count }, (_, i) => ({
        ...base,
        name: `p${i}`,
      }));
      const { run, requests } = setup([initial(reviews)], {
        packages: reviews.map(
          ({ registry, name, currentVersion, targetVersion }) => ({
            registry: registry as "NPM",
            name,
            currentVersion,
            targetVersion,
          }),
        ),
      });
      const result = await run();
      expect(result.reviews).toHaveLength(count);
      for (const row of result.reviews) {
        expect(row.changelog.statements?.items).toHaveLength(101);
        expect(
          row.changelog.statements?.items[100]?.classification,
        ).toMatchObject({ ambiguous: false, tierConfidence: 0.1 });
      }
      expect(requests).toHaveLength(1);
      expect(requests[0]!.variables.packages).toHaveLength(count);
    });
  it("preserves duplicate canonical reviews in order", async () => {
    const go = {
      ...review(),
      registry: "GO" as const,
      name: "example.com/pkg",
      currentVersion: "v0.0.0",
      targetVersion: "v1.0.0",
    };
    const { run, requests } = setup([initial([go, review(), go])], {
      packages: [go, identity, go],
    });
    expect((await run()).reviews.map((r) => r.name)).toEqual([
      go.name,
      identity.name,
      go.name,
    ]);
    expect(requests).toHaveLength(1);
  });
  it("accepts filtered position gaps and coverage beyond the ordinary entry sample", async () => {
    const body = initial([review(evidence(3))]);
    const r = body.data.packageUpgradeReview.reviews[0]!;
    r.changelog.statements.items.splice(1, 1);
    r.changelog.statements.matchingCount = 2;
    r.changelog.statements.coverage[0]!.statementsNoImpact = 1;
    r.changelog.riskCoverage.unitsNoImpact = 1;
    r.changelog.riskCoverage.itemsMustActConfident = 2;
    const result = await setup([body]).run();
    expect(
      result.reviews[0]!.changelog.statements!.items.map(
        (item) => item.position,
      ),
    ).toEqual([0, 2]);
    expect(result.reviews[0]!.changelog.entries).toEqual([]);
  });
  it("keeps unassessed statements in focused and all but omits them from tier filters", async () => {
    for (const changesSelection of [
      "focused",
      "all",
      "actionable",
      "important",
    ] as const) {
      const broad =
        changesSelection === "focused" || changesSelection === "all";
      const body = initial([review(evidence(2))]);
      const r = body.data.packageUpgradeReview.reviews[0]!;
      for (const item of r.changelog.statements.items)
        Reflect.set(item, "classification", null);
      Object.assign(r.changelog.statements.coverage[0]!, {
        status: "NOT_ASSESSED",
        statementsAssessed: 0,
        statementsNotAssessed: 2,
      });
      Object.assign(r.changelog.riskCoverage, {
        versionsClassified: 0,
        versionsNotAssessed: 1,
        itemsMustActConfident: 0,
      });
      if (!broad) {
        r.changelog.statements.items = [];
        r.changelog.statements.matchingCount = 0;
      }
      const result = await setup([body], {
        changesSelection,
      }).run();
      expect(result.reviews[0]!.changelog.statements!.items).toHaveLength(
        broad ? 2 : 0,
      );
      expect(
        result.reviews[0]!.changelog.statements!.coverage[0]!
          .statementsNotAssessed,
      ).toBe(2);
    }
  });
  it("rejects focused evidence that drops an unassessed statement", async () => {
    const row = review(evidence(1));
    row.changelog.statements.items = [];
    row.changelog.statements.matchingCount = 0;
    Object.assign(row.changelog.statements.coverage[0]!, {
      status: "NOT_ASSESSED",
      statementsAssessed: 0,
      statementsNotAssessed: 1,
    });
    Object.assign(row.changelog.riskCoverage, {
      versionsClassified: 0,
      versionsNotAssessed: 1,
      itemsMustActConfident: 0,
    });
    await expect(setup([initial([row])]).run()).rejects.toThrow(
      "assessment coverage",
    );
  });
  it("allows should-know statements only in selections that include them", async () => {
    const row = review(evidence(1));
    row.changelog.statements.items[0]!.classification.tier = "SHOULD_KNOW";
    Object.assign(row.changelog.riskCoverage, {
      itemsMustActConfident: 0,
      itemsShouldKnowConfident: 1,
    });
    const body = initial([row]);
    await expect(
      setup([body], { changesSelection: "actionable" }).run(),
    ).rejects.toThrow("whole-range counters");
    const result = await setup([body], { changesSelection: "important" }).run();
    expect(result.reviews[0]!.changelog.statements!.matchingCount).toBe(1);
  });
  it("accepts zero parsed units with honest missing-note coverage", async () => {
    const body = initial([review(evidence(0))]);
    const r = body.data.packageUpgradeReview.reviews[0]!;
    r.changelog.statements.coverage[0]!.status = "WITHOUT_NOTES";
    Object.assign(r.changelog.riskCoverage, {
      versionsClassified: 0,
      versionsWithoutNotes: 1,
    });
    expect(
      (await setup([body]).run()).reviews[0]!.changelog.statements!.items,
    ).toEqual([]);
  });
  it("retains oversize statement truncation and nullable confidence without interpreting it", async () => {
    const body = initial([review(evidence(1))]);
    const r = body.data.packageUpgradeReview.reviews[0]!;
    const item = r.changelog.statements.items[0]!;
    item.textTruncated = true;
    item.classification.tier = "UNCLASSIFIED";
    Reflect.set(item.classification, "tierConfidence", null);
    Object.assign(r.changelog.riskCoverage, {
      itemsMustActConfident: 0,
      itemsUnclassified: 1,
    });
    r.changelog.statements.coverage[0]!.statementsUnclassified = 1;
    const result = await setup([body]).run();
    expect(result.reviews[0]!.changelog.statements!.items[0]).toMatchObject({
      textTruncated: true,
      fullText: item.fullText,
      classification: { tier: "UNCLASSIFIED", ambiguous: false },
    });
  });
  it("triage omits selected arrays without fabricating empty evidence", async () => {
    const body = initial([review(evidence(1))]);
    const changelog = body.data.packageUpgradeReview.reviews[0]!.changelog;
    for (const field of ["statements", "entries", "sampledEntries"])
      Reflect.deleteProperty(changelog, field);
    const { run, requests } = setup([body], { changelogView: "triage" });
    const result = await run();
    expect(result.reviews[0]!.changelog.statements).toBeUndefined();
    expect(result.reviews[0]!.changelog.entries).toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(requests[0]!.query).not.toContain("statements(");
  });
  it("keeps all nullable classification and no-impact evidence distinct", async () => {
    const body = initial([review(evidence(2))]);
    const r = body.data.packageUpgradeReview.reviews[0]!;
    r.changelog.statements.items[0]!.classification.tier = "NO_IMPACT";
    Reflect.set(r.changelog.statements.items[1]!, "classification", null);
    Object.assign(r.changelog.statements.coverage[0]!, {
      status: "NOT_ASSESSED",
      statementsAssessed: 1,
      statementsNotAssessed: 1,
      statementsNoImpact: 1,
    });
    Object.assign(r.changelog.riskCoverage, {
      versionsClassified: 0,
      versionsNotAssessed: 1,
      itemsMustActConfident: 0,
      unitsNoImpact: 1,
    });
    const { run } = setup([body], { changesSelection: "all" });
    const items = (await run()).reviews[0]!.changelog.statements!.items;
    expect(items[0]!.classification?.tier).toBe("NO_IMPACT");
    expect(items[1]!.classification).toBeNull();
  });
  for (const mutate of [
    (p: ReturnType<typeof evidence>) => {
      p.totalCount++;
    },
    (p: ReturnType<typeof evidence>) => {
      p.matchingCount++;
    },
    (p: ReturnType<typeof evidence>) => {
      p.items.push(statement(100));
    },
    (p: ReturnType<typeof evidence>) => {
      p.items[1]!.position = 0;
    },
    (p: ReturnType<typeof evidence>) => {
      p.items[0]!.version = "missing";
    },
    (p: ReturnType<typeof evidence>) => {
      p.items[0]!.classification.tier = "NO_IMPACT";
    },
  ])
    it(`rejects malformed selected evidence %#`, async () => {
      const body = initial();
      mutate(body.data.packageUpgradeReview.reviews[0]!.changelog.statements);
      const { run } = setup([body]);
      await expect(run()).rejects.toThrow(
        MalformedPackageIntelligenceResponseError,
      );
    });
  it("rejects disagreement with whole-range counters", async () => {
    const body = initial();
    body.data.packageUpgradeReview.reviews[0]!.changelog.riskCoverage
      .itemsMustActConfident--;
    await expect(setup([body]).run()).rejects.toThrow(
      MalformedPackageIntelligenceResponseError,
    );
  });
  for (const field of [
    "fullText",
    "sourcePosition",
    "model",
    "formulation",
    "tierConfidence",
    "kindConfidence",
  ])
    it(`requires selected JSON ${field}`, async () => {
      const body = initial([review(evidence(1))]);
      const item =
        body.data.packageUpgradeReview.reviews[0]!.changelog.statements
          .items[0]!;
      Reflect.deleteProperty(
        ["fullText", "sourcePosition"].includes(field)
          ? item
          : item.classification,
        field,
      );
      await expect(setup([body]).run()).rejects.toThrow("evidence fields");
    });
});

describe("upgrade statement projections", () => {
  for (const view of ["text", "json", "triage"] as const)
    for (const changesSelection of [
      "focused",
      "actionable",
      "important",
      "all",
    ] as const)
      it(`fetches only consumed changelog fields for ${view} ${changesSelection}`, async () => {
        const params: PackageUpgradeReviewParams = {
          changesSelection,
          packages: [identity],
          includeTransitiveSecurity: true,
          includeDependencyIssues: true,
          changelogLimit: 20,
          changelogView: view,
        };
        const { requests, run } = setup([initial()], params);
        await run();
        expect(requests).toHaveLength(1);
        const { query, variables } = requests[0]!;
        expect(variables).not.toHaveProperty("offset");
        expect(variables).not.toHaveProperty("tiers");
        expect(query).not.toMatch(
          /statements\(|nextOffset|remainingCount|\$tiers|\$offset/,
        );
        expect(query).toContain("riskCoverage {");
        if (view === "triage") {
          expect(variables).not.toHaveProperty("selection");
          expect(query).not.toContain("$selection");
        } else {
          expect(variables.selection).toBe(changesSelection.toUpperCase());
          expect(query).toContain("$selection: UpgradeEvidenceSelection!");
          expect(query).toContain("items {");
          expect(query).toContain("classification { tier ambiguous kind");
          expect(query).toContain("context { heading text textTruncated");
        }
        expect(query.match(/statusEvidence { source observedAt/g)).toHaveLength(
          2,
        );
        expect(query).not.toContain("observedAt status authority method");
        expect(query.includes("observedAt status")).toBe(view === "json");
        expect(query.match(/gaps { source reason }/g)).toHaveLength(2);
        expect(query.includes("authority")).toBe(view === "json");
        expect(
          packageUpgradeReviewQuery({ ...params, verbose: true }),
        ).toContain("authority");
        expect(query).toMatch(/migrationGuides\s*\{\s*url\s+label\s*\}/);
        expect(query).not.toContain("riskItems");
        expect(query).not.toContain("itemsOmitted");
        expect(query.includes("evidence(selection: $selection)")).toBe(
          view !== "triage",
        );
        expect(query.includes("commits { sha url }")).toBe(view === "json");
        expect(query.includes("generation { status reason notice }")).toBe(
          false,
        );
        expect(query.includes("generation { status reason }")).toBe(
          view !== "triage",
        );
        expect(query.includes("fullText")).toBe(view === "json");
        expect(query.includes("tierConfidence")).toBe(view === "json");
        expect(query.includes("sourcePosition")).toBe(view === "json");
        if (view === "text") {
          expect(query.match(/entries \{([^}]+)\}/)?.[1]).not.toContain("body");
          expect(query).not.toContain("bodyPreview");
        }
        if (view === "triage")
          for (const field of ["entries {", "sampledEntries {"])
            expect(
              query.slice(
                query.indexOf("changelog {"),
                query.indexOf("compatibility {"),
              ),
            ).not.toContain(field);
      });
});

describe("upgrade advisory publications", () => {
  it.each(["text", "json", "triage"] as const)(
    "selects publication pointers only for rows consumed by %s",
    (changelogView) => {
      const query = packageUpgradeReviewQuery({
        packages: [identity],
        includeTransitiveSecurity: true,
        includeDependencyIssues: false,
        changelogLimit: 20,
        changelogView,
      });
      const fields =
        "advisoryPublications { advisoryId originalId sourcePublisher url }";
      const directFragment = query
        .split("fragment PackageUpgradeAdvisoryFields")[1]
        ?.split("fragment PackageUpgradeTransitivePackagePageFields")[0];
      expect(directFragment?.includes(fields)).toBe(changelogView === "json");
      const current = query
        .split("        current {\n")[1]
        ?.split("        target {\n")[0];
      const target = query
        .split("        target {\n")[1]
        ?.split("        added {\n")[0];
      expect(current?.includes(fields)).toBe(false);
      expect(target?.includes(fields)).toBe(changelogView === "triage");
      expect(query).not.toMatch(/\b(fixed|introduced|unchanged)\s*\{/);
      for (const name of ["added", "removed", "notAddressed"]) {
        const row = query
          .split(`        ${name} {\n`)[1]
          ?.split("\n        }")[0];
        expect(row?.includes(fields)).toBe(changelogView === "text");
      }
      expect(
        query
          .split("fragment PackageUpgradeTransitivePackagePageFields")[1]
          ?.includes(fields),
      ).toBe(changelogView !== "triage");
      expect(query).not.toContain("sourceDetails");
      expect(query).not.toContain("occurrenceSamples");
    },
  );
});

describe("upgrade migration guides", () => {
  for (const changelogView of ["text", "json", "triage"] as const) {
    for (const migrationGuides of [
      [{ url: "https://example.com/migrate", label: "Version 2" }],
      [],
      undefined,
    ]) {
      it(`preserves ${migrationGuides === undefined ? "absent" : migrationGuides.length ? "available" : "empty"} guides in ${changelogView}`, async () => {
        const row = { ...review(evidence(1)), migrationGuides };
        const { run } = setup([initial([row])], { changelogView });
        const result = await run();
        expect(result.reviews[0]?.migrationGuides).toEqual(migrationGuides);
      });
    }
  }
});

describe("upgrade assessment evidence", () => {
  it("preserves unknown counts, future enum values and arbitrary detail codes", async () => {
    const body = initial([review(evidence(1))]);
    const row = body.data.packageUpgradeReview.reviews[0]!;
    const unknownDetails = [
      {
        section: "SECURITY",
        code: "future_code",
        message: "Missing version. Did you mean 1.2.3?",
        retryable: false,
      },
    ];
    Reflect.set(row, "unknownDetails", unknownDetails);
    Reflect.set(row.security, "current", {
      version: "1.0.0",
      affectedCount: 0,
      nonAffectingCount: 1,
      unknownVulnerabilityCount: 2,
      allCount: 3,
      assessmentStatus: "FUTURE_STATUS",
      advisories: [
        {
          id: "OSV-test",
          aliases: [],
          fixedIn: [],
          assessmentStatus: "FUTURE_ADVISORY_STATUS",
          assessmentReasons: ["FUTURE_REASON"],
        },
      ],
    });
    const { run, requests } = setup([body]);
    const result = await run();
    expect(result.reviews[0]?.unknownDetails).toEqual(unknownDetails);
    expect(result.reviews[0]?.unknowns).toEqual(
      unknownDetails.map((detail) => detail.message),
    );
    expect(result.reviews[0]?.security.current).toMatchObject({
      unknownVulnerabilityCount: 2,
      assessmentStatus: "FUTURE_STATUS",
    });
    expect(result.reviews[0]?.security.current?.advisories[0]).toMatchObject({
      assessmentStatus: "FUTURE_ADVISORY_STATUS",
      assessmentReasons: ["FUTURE_REASON"],
    });
    const query = requests[0]!.query;
    expect(query).toContain("unknownVulnerabilityCount");
    expect(query).toContain("assessmentStatus");
    expect(query).toContain("assessmentReasons");
    expect(query).toContain(
      "unknownDetails { section code message retryable }",
    );
  });
});

describe("assessment projection breadth", () => {
  it.each(["text", "json", "triage"] as const)(
    "selects Go changelog entry evidence for %s",
    async (changelogView) => {
      const go = {
        ...identity,
        registry: "GO",
        name: "example.com/mod",
      } as const;
      const releaseProvenance = {
        kind: "REPOSITORY_TAG" as const,
        gitRef: "refs/tags/v1.0.0",
        commitSha: "0123456789abcdef",
        ...(changelogView === "json"
          ? { repoUrl: "https://github.com/example/project" }
          : {}),
      };
      const body = initial([{ ...review(evidence(1)), ...go }]);
      Object.assign(body.data.packageUpgradeReview.reviews[0]!.changelog, {
        entries: [
          {
            version: go.targetVersion,
            detailSource: null,
            releaseProvenance,
            projectTagUnavailableReason: null,
          },
        ],
        sampledEntries: [
          {
            version: go.currentVersion,
            detailSource: null,
            releaseProvenance: null,
            releaseProvenanceUnavailableReason: "TAG_UNAVAILABLE",
          },
        ],
      });
      const params = { packages: [go], changelogView };
      const { run, requests } = setup([body], params);
      const result = await run();
      expect(
        requests[0]?.query.match(/releaseProvenanceUnavailableReason/g) ?? [],
      ).toHaveLength(changelogView === "triage" ? 0 : 2);
      expect(
        requests[0]?.query.match(
          /releaseProvenance \{ kind gitRef commitSha repoUrl \}/g,
        ) ?? [],
      ).toHaveLength(changelogView === "json" ? 2 : 0);
      expect(result.reviews[0]?.changelog.entries?.[0]).toEqual({
        version: go.targetVersion,
        releaseProvenance,
      });
      expect(result.reviews[0]?.changelog.sampledEntries?.[0]).toEqual({
        version: go.currentVersion,
        releaseProvenanceUnavailableReason: "TAG_UNAVAILABLE",
      });

      if (changelogView !== "triage") {
        const summaryRun = setup([body], params);
        const compact = await summaryRun.compact();
        const query = summaryRun.requests[0]?.query ?? "";
        expect(query.match(/releaseProvenanceUnavailableReason/g)).toHaveLength(
          1,
        );
        expect(query).not.toContain("sampledEntries");
        expect(query).toMatch(
          changelogView === "json"
            ? /releaseProvenance \{ kind gitRef commitSha repoUrl \}/
            : /releaseProvenance \{ kind gitRef commitSha\s*\}/,
        );
        expect(
          compact.reviews[0]?.changelog.entries?.[0]?.releaseProvenance,
        ).toEqual(releaseProvenance);
      }

      expect(packageUpgradeSummaryQuery(false, false, "json")).not.toContain(
        "releaseProvenanceUnavailableReason",
      );
    },
  );
  it("requests only target reasons for compact upgrade text and none for compact JSON", () => {
    for (const single of [true, false]) {
      const query = packageUpgradeSummaryQuery(single, true);
      for (const text of [true, false]) {
        const selection = packageUpgradeSummaryQuery(single, text);
        expect(
          selection.match(
            /(?:current|target)ReleaseProvenance \{ kind repoUrl gitRef commitSha \}/g,
          ),
        ).toHaveLength(2);
      }
      expect(query.match(/assessmentReasons/g)).toHaveLength(1);
      expect(query).toMatch(
        /target \{[^}]*advisories \{[^}]*assessmentReasons/,
      );
      expect(packageUpgradeSummaryQuery(single, false)).not.toContain(
        "assessmentReasons",
      );
    }
  });
  it("keeps generic detail messages in compact text but omits unused retryability and advisory assessment fields", () => {
    const params: PackageUpgradeReviewParams = {
      packages: [identity],
      includeTransitiveSecurity: false,
      includeDependencyIssues: false,
      changelogLimit: 20,
      changelogView: "triage",
    };
    for (const changelogView of ["triage", "text", "json"] as const) {
      const selection = packageUpgradeReviewQuery({ ...params, changelogView });
      expect(
        selection.match(
          /(?:current|target)ReleaseProvenance \{ kind repoUrl gitRef commitSha \}/g,
        ),
      ).toHaveLength(2);
      expect(selection.indexOf("targetReleaseProvenance")).toBeLessThan(
        selection.indexOf("security {"),
      );
    }
    const query = packageUpgradeReviewQuery(params);
    expect(query).toMatch(/unknownDetails\s*\{\s*section code message\s*\}/);
    expect(query).not.toContain("retryable");
    expect(query).not.toContain("assessmentReasons");
    expect(query).toContain("unknownVulnerabilityCount");
    const detailed = packageUpgradeReviewQuery({
      ...params,
      changelogView: "text",
    });
    expect(detailed).toContain("assessmentReasons");
    expect(detailed).not.toContain("retryable");
    expect(
      packageUpgradeReviewQuery({ ...params, changelogView: "json" }),
    ).toContain("retryable");
  });
});

describe("upgrade unknown-message fetching", () => {
  it("selects one source for unknown prose across every view", () => {
    for (const changelogView of ["text", "triage", "json"] as const) {
      const query = packageUpgradeReviewQuery({
        packages: [identity],
        includeTransitiveSecurity: false,
        includeDependencyIssues: false,
        changelogLimit: 20,
        changelogView,
      });
      expect(query).not.toMatch(/\bunknowns\b/);
      expect(query).toMatch(/unknownDetails\s*\{\s*section code message/);
    }
  });
});

it.each(["json", "triage", "text"] as const)(
  "preserves nullable lifecycle dates and a missing side in %s",
  async (changelogView) => {
    const lifecycle = {
      target: null,
      current: {
        findings: [],
        retainedWarnings: [],
        contentSafety: { filtered: false },
        upstreamSupport: {
          product: "Demo",
          line: "1",
          status: "CONFLICTING",
          stale: false,
          endsOn: null,
          securityEvidence: [],
          gaps: [],
        },
      },
    };
    const item = { ...review(evidence(1)), lifecycle };
    const { run, requests } = setup([initial([item])], { changelogView });
    expect((await run()).reviews[0]?.lifecycle).toEqual(lifecycle);
    expect(requests).toHaveLength(1);
  },
);

describe("summary wire projection", () => {
  for (const size of [1, 30]) {
    it(`requests only the needed evidence at ${size} positions`, async () => {
      const currentReleaseProvenance = { kind: "REGISTRY" } as const;
      const row = {
        ...review(evidence(2)),
        currentReleaseProvenance,
        targetReleaseProvenance: null,
      };
      if (size > 1) Reflect.deleteProperty(row.changelog.statements, "items");
      const { compact, requests } = setup([initial(Array(size).fill(row))], {
        packages: Array(size).fill(identity),
        changesSelection: "important",
      });
      const result = await compact();
      expect(requests).toHaveLength(1);
      const request = requests[0]!;
      expect(request.variables).toMatchObject({
        selection: "IMPORTANT",
        includeTransitiveSecurity: true,
        includeDependencyIssues: true,
      });
      expect(request.variables.packages).toHaveLength(size);
      expect(request.query).toContain("totalCount matchingCount");
      expect(request.query).toContain("coverage { version status");
      expect(request.query).toContain("target { version");
      expect(request.query).toContain("advisoryPublications");
      const securitySelection = request.query.match(
        /security\s*\{([\s\S]*?)\n\s*changelog\s*\{/,
      )?.[1];
      expect(securitySelection).toBeDefined();
      expect(securitySelection).toMatch(
        /target\s*\{[^}]*advisories\s*\{\s*id\s+summary\s+severity/,
      );
      expect(securitySelection).toMatch(/current\s*\{[^}]*\}/);
      expect(securitySelection).not.toMatch(/current\s*\{[^}]*\bsummary\b/);
      expect(securitySelection).not.toMatch(
        /(?:added|removed|notAddressed)\s*\{[^}]*\bsummary\b/,
      );
      expect(request.query).not.toMatch(
        /\b(?:fullText|commits|body|model|sampledEntries|aliases|unchanged|introducedPackages)\b/,
      );
      expect(request.query.includes("items {")).toBe(size === 1);
      expect(request.query.includes("entries {")).toBe(size === 1);
      expect(result.reviews).toHaveLength(size);
      expect(result.reviews[0]?.currentReleaseProvenance).toEqual(
        currentReleaseProvenance,
      );
      expect(result.reviews[0]).not.toHaveProperty("targetReleaseProvenance");
      expect(result.reviews[0]?.changelog.statements?.matchingCount).toBe(2);
      expect(result.reviews[0]?.changelog.statements?.items?.length).toBe(
        size === 1 ? 2 : undefined,
      );
    });
  }
  for (const issue of [
    "coverage",
    "filter",
    "ordering",
    "missing single items",
  ]) {
    it("rejects inconsistent " + issue + " without another call", async () => {
      const row = review(evidence(1));
      if (issue === "coverage")
        row.changelog.statements.coverage[0]!.statementsTotal = 2;
      if (issue === "filter") row.changelog.statements.matchingCount = 0;
      if (issue === "ordering") Reflect.set(row, "targetVersion", "2.0.0");
      Reflect.deleteProperty(row.changelog.statements, "items");
      const size = issue === "missing single items" ? 1 : 2;
      const { compact, requests } = setup([initial(Array(size).fill(row))], {
        packages: Array(size).fill(identity),
      });
      await expect(compact()).rejects.toBeInstanceOf(
        MalformedPackageIntelligenceResponseError,
      );
      expect(requests).toHaveLength(1);
    });
  }
});

it("selects only advisory component data and restores direct aliases without duplicate lists", async () => {
  const component = {
    component: "OpenSSL",
    currentVersions: ["3"],
    targetVersions: null,
    fixedCount: 1,
    notAddressedCount: 2,
    introducedCount: 0,
    targetAffectedCount: null,
  };
  const body = initial();
  const security = body.data.packageUpgradeReview.reviews[0]!.security;
  const row = { id: "one", aliases: [], fixedIn: [] };
  Object.assign(security, {
    bundledComponents: [component],
    removed: [row],
    added: [{ ...row, id: "two" }],
    notAddressed: [{ ...row, id: "three" }],
  });
  const { compact, run, requests } = setup([body, body]);
  const full = (await run()).reviews[0]!.security;
  expect(full.fixed).toEqual([row]);
  expect(full.introduced).toEqual(full.added);
  expect(full.unchanged).toEqual(full.notAddressed);
  expect(full.bundledComponents).toEqual([component]);
  expect((await compact()).reviews[0]!.security.bundledComponents).toEqual([
    component,
  ]);
  for (const { query } of requests) {
    expect(query).toContain(
      "bundledComponents { component currentVersions targetVersions fixedCount notAddressedCount introducedCount targetAffectedCount }",
    );
    expect(query).not.toMatch(
      /unidentified|\b(fixed|introduced|unchanged)\s*\{/i,
    );
  }
});
