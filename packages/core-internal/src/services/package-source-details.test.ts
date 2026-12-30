import { describe, expect, it, mock } from "bun:test";
import { defaultAdvisoryDetails } from "./advisory-test-helpers.js";
import type {
  OsvSourceDetails,
  VulnerabilitySourceEntry,
} from "./osv-source-details.js";
import {
  MalformedPackageIntelligenceResponseError,
  PackageIntelligenceServiceImpl,
  type PackageVulnerabilitiesParams,
} from "./package-intelligence-service.js";
import { createMockTokenProvider } from "./test-helpers.js";

type Publisher = "OSV" | "CVE_LIST" | "GITHUB_PROJECT" | "VCPKG";
type Lookup = "advisory" | "cveListDetails";
type Relationship = "PACKAGE" | "RELATED";
interface Request {
  query: string;
  variables: Record<string, unknown> & { ids?: string[] };
}

function source(id: string, sourceUrl?: string): OsvSourceDetails {
  const { affected: _, ...detail } = structuredClone(defaultAdvisoryDetails);
  return {
    ...detail,
    osvId: id,
    sourceUrl: sourceUrl ?? `https://osv.dev/vulnerability/${id}`,
    relatedIds: ["RELATED-example"],
    credits: [
      {
        name: "Researcher",
        contact: ["", "researcher@example.org"],
        type: "FUTURE_ROLE",
      },
    ],
  };
}

/** A finding, with the publishers of its own ID and of other originals. */
function row(
  id: string | null,
  own: Publisher[] = ["OSV"],
  others: Publisher[] = [],
  relationship: Relationship = "PACKAGE",
) {
  const publication = (originalId: string) => (sourcePublisher: Publisher) => ({
    advisoryId: id ?? "",
    originalId,
    sourcePublisher,
    url: "https://example.test/advisory",
  });
  return {
    relationship,
    assessmentComplete: true,
    osvId: id,
    summary: "Imported assessment",
    aliases: [],
    affectsInspectedVersion: true,
    matchedAffectedVersionRanges: ["<2"],
    affectedVersionRanges: ["<2"],
    affectedVersionRangesCount: 1,
    affectedVersionRangesTruncated: false,
    fixedInVersions: ["2"],
    duplicateIds: [],
    advisoryPublications: [
      ...own.map(publication(id ?? "")),
      ...others.map(publication("OTHER-original")),
    ],
  };
}
type Row = ReturnType<typeof row>;

function page(entries: Row[]) {
  return {
    entries,
    pageInfo: {
      hasNextPage: false,
      endCursor: null,
      totalCount: entries.length,
    },
  };
}
function reportBody(direct: Row[], related: Row[] = [], bundled: Row[] = []) {
  return {
    data: {
      packageVulnerabilities: {
        package: { registry: "NPM", name: "example", version: "1" },
        security: {
          bundledAdvisoryGroups: bundled.length
            ? [
                {
                  component: "OpenSSL",
                  componentVersion: "1.1.1",
                  platform: "linux-x64",
                  uncertaintyFlags: [],
                  advisoryCount: bundled.length,
                  componentAdvisories: bundled.map(({ osvId }) => ({
                    advisoryId: osvId,
                    severityScore: null,
                    severityBand: "UNSCORED",
                  })),
                },
              ]
            : [],
          coverageGaps: [],
          assessmentStatus: "AFFECTED",
          assessmentReasons: [],
          assessmentComplete: true,
          unknownVulnerabilityCount: 0,
          affectedVulnerabilityCount: direct.length,
          nonAffectingVulnerabilityCount: 0,
          allVulnerabilityCount: direct.length,
          currentVersionAffected: true,
          advisories: page(direct),
          related: page(related),
          bundledAdvisories: page(bundled),
        },
      },
    },
  };
}

const found = (field: Lookup, id: string) =>
  field === "advisory"
    ? { advisory: source(id), unknownDetails: [] }
    : {
        cveListDetails: source(id, `https://www.cve.org/CVERecord?id=${id}`),
      };
const lookupField = ({ query }: Request): Lookup =>
  query.includes("cveListDetails {") ? "cveListDetails" : "advisory";
const isPage = ({ query }: Request): boolean =>
  query.startsWith("query PackageVulnerabilities(");

/** Answers each source request with its reports, unless `answer` replaces it. */
function setup(
  report: ReturnType<typeof reportBody>,
  answer: (request: Request) => unknown = () => undefined,
) {
  const requests: Request[] = [];
  const respond = (request: Request): unknown => {
    if (isPage(request)) return report;
    const { ids } = request.variables;
    if (ids)
      return {
        data: {
          vulnerabilityLookup: ids.map((id) => found(lookupField(request), id)),
        },
      };
    return rowBody(
      ...Object.keys(request.variables)
        .filter((name) => /^id\d+$/.test(name))
        .map((name) => projectSource(String(request.variables[name]))),
    );
  };
  const fetchFn = mock(async (_url: unknown, init?: RequestInit) => {
    const request: Request = JSON.parse(String(init?.body));
    requests.push(request);
    return new Response(
      JSON.stringify((await answer(request)) ?? respond(request)),
    );
  });
  const service = new PackageIntelligenceServiceImpl(
    "https://example.test/graphql",
    createMockTokenProvider(),
    fetchFn as unknown as typeof fetch,
  );
  return {
    requests,
    lookups: () => requests.filter((request) => !isPage(request)),
    run: (options: Partial<PackageVulnerabilitiesParams> = {}) =>
      service.packageVulnerabilities({
        registry: "NPM",
        packageName: "example",
        bundledGuidanceView: "text",
        includeSourceDetails: true,
        ...options,
      }),
  };
}
const projectSource = (id: string) =>
  source(id, `https://github.com/example/repo/security/advisories/${id}`);
function rowBody(...sources: Array<OsvSourceDetails | null>) {
  return {
    data: {
      packageVulnerabilities: {
        security: Object.fromEntries(
          sources.map((sourceDetails, index) => [
            `row${index}`,
            { entries: [{ sourceDetails }] },
          ]),
        ),
      },
    },
  };
}
/** Replace the source answers, but not the report page. */
const sourcesAnswer = (body: unknown) => (request: Request) =>
  isPage(request) ? undefined : body;
function failure(
  path: Array<string | number> | undefined,
  code = "UPSTREAM_ERROR",
  extensions: Record<string, unknown> = {},
) {
  return {
    message: "Private provider message must not be displayed",
    path,
    extensions: { code, retryable: true, ...extensions },
  };
}

/** A lookup's reason for a missing report. */
const reason = (code: string, retryable: boolean) => ({
  code,
  message: "Private provider message must not be displayed",
  retryable,
});
const REPORT_FIELDS =
  "osvId aliases summary details sourceUrl publishedAt modifiedAt withdrawnAt schemaVersion relatedIds upstreamIds credits { name contact type } severity { type score source } references { type url } contentSafety { filtered modifications }";
const normal = (query: string | undefined) =>
  query?.replace(/\s+/g, " ").trim();

describe("source reports of package findings", () => {
  it.each([undefined, false])(
    "reads no report when opt-in=%s, and pages the findings alike",
    async (includeSourceDetails) => {
      const direct = [row("OSV-1"), row("CVE-2", ["CVE_LIST"])];
      const plain = setup(reportBody(direct));
      const report = await plain.run({ includeSourceDetails });
      expect(plain.requests).toHaveLength(1);
      expect(report.sourceDetails).toBeUndefined();
      const detailed = setup(reportBody(direct));
      await detailed.run();
      for (const { query } of [plain.requests[0]!, detailed.requests[0]!]) {
        expect(query).toContain("advisories: advisories(first: 100,");
        expect(query).not.toMatch(
          /sourceDetails|vulnerabilityLookup|schemaVersion|credits|\bdetails\b/,
        );
      }
    },
  );

  it("sends exactly the report fields to the lookup of each source", async () => {
    const { run, lookups } = setup(
      reportBody([
        row("OSV-1"),
        row("CVE-2", ["CVE_LIST"]),
        row("GHSA-3", ["GITHUB_PROJECT", "OSV"]),
      ]),
    );
    const report = await run({ version: "1", minSeverity: 7 });
    expect(
      lookups().map(({ query, variables }) => [normal(query), variables]),
    ).toEqual([
      [
        `query VulnerabilitySourceReports($ids: [String!]!) { vulnerabilityLookup(ids: $ids) { advisory { ${REPORT_FIELDS} } unknownDetails { code message retryable } } }`,
        { ids: ["OSV-1"] },
      ],
      [
        `query VulnerabilitySourceReports($ids: [String!]!) { vulnerabilityLookup(ids: $ids) { cveListDetails { ${REPORT_FIELDS} } } }`,
        { ids: ["CVE-2"] },
      ],
      [
        `query VulnerabilityRowSourceReports($registry: Registry!, $name: String!, $version: String, $minSeverity: Float, $includeWithdrawn: Boolean, $id0: String!) { packageVulnerabilities(registry: $registry, name: $name, version: $version, minSeverity: $minSeverity, includeWithdrawn: $includeWithdrawn, deduplicate: true) { security { row0: advisories(first: 1, scope: ALL, relationship: PACKAGE, osvId: $id0) { entries { sourceDetails { ${REPORT_FIELDS} } } } } } }`,
        {
          registry: "NPM",
          name: "example",
          version: "1",
          minSeverity: 7,
          id0: "GHSA-3",
        },
      ],
    ]);
    expect(report.sourceDetails).toEqual([
      { advisoryId: "OSV-1", source: source("OSV-1") },
      {
        advisoryId: "CVE-2",
        source: source("CVE-2", "https://www.cve.org/CVERecord?id=CVE-2"),
      },
      { advisoryId: "GHSA-3", source: projectSource("GHSA-3") },
    ]);
    // Reports explain findings and never change them.
    expect(report.security?.affectedVulnerabilityCount).toBe(3);
    expect(report.security?.vulnerabilities?.[0]?.summary).toBe(
      "Imported assessment",
    );
  });

  it.each<[string, Publisher[], Publisher[], Lookup | "row"]>([
    ["OSV", ["OSV"], [], "advisory"],
    ["OSV beside the CVE List", ["CVE_LIST", "OSV"], [], "advisory"],
    ["no publication", [], [], "advisory"],
    ["only another CVE List original", [], ["CVE_LIST"], "advisory"],
    ["only the CVE List", ["CVE_LIST"], [], "cveListDetails"],
    ["the CVE List beside other OSV", ["CVE_LIST"], ["OSV"], "cveListDetails"],
    ["only a project", ["GITHUB_PROJECT"], [], "row"],
    ["a project and OSV", ["GITHUB_PROJECT", "OSV"], [], "row"],
    ["a port and OSV", ["VCPKG", "OSV"], [], "row"],
  ])(
    "reads a finding that cites %s from its source",
    async (_, own, others, origin) => {
      const { run, lookups } = setup(
        reportBody([row("CVE-2026-1", own, others)]),
      );
      const report = await run();
      const [lookup] = lookups();
      expect(lookups()).toHaveLength(1);
      expect(
        lookup?.query.includes("vulnerabilityLookup(")
          ? lookupField(lookup)
          : "row",
      ).toBe(origin);
      expect(report.sourceDetails?.[0]?.source?.osvId).toBe("CVE-2026-1");
    },
  );

  // The links can miss the publisher that a finding represents. These cases are
  // wrong until the report names it; they fail here as soon as they are right.
  it.failing.each<[string, Publisher[], Lookup | "row"]>([
    ["a project without its link", [], "row"],
    ["a port without its link", [], "row"],
    ["the CVE List without its link", [], "cveListDetails"],
    ["a project of which only the OSV link is left", ["OSV"], "row"],
    ["OSV of which only the CVE List link is left", ["CVE_LIST"], "advisory"],
    [
      "the CVE List of which only the OSV link is left",
      ["OSV"],
      "cveListDetails",
    ],
  ])("reads the report of %s from its source", async (_, links, origin) => {
    const { run, lookups } = setup(reportBody([row("CVE-2026-1", links)]));
    await run();
    const [lookup] = lookups();
    expect(
      lookup?.query.includes("vulnerabilityLookup(")
        ? lookupField(lookup)
        : "row",
    ).toBe(origin);
  });

  it("reads five distinct IDs per request and five requests at once, in finding order", async () => {
    const direct = Array.from({ length: 32 }, (_, i) => row(`OSV-${i}`));
    const related = [row("OSV-related", ["OSV"], [], "RELATED")];
    // A bundled finding can also be a finding of the package itself.
    const bundled = [row("OSV-3"), row("OSV-bundled")];
    let running = 0;
    let most = 0;
    let sent = 0;
    const { run, lookups } = setup(
      reportBody(direct, related, bundled),
      async (request) => {
        if (isPage(request)) return undefined;
        most = Math.max(most, ++running);
        // Later requests of a round answer first.
        await Bun.sleep(12 - 2 * (sent++ % 5));
        running--;
        return undefined;
      },
    );
    const report = await run();
    const ids = lookups().map(({ variables }) => variables.ids ?? []);
    expect(ids.map(({ length }) => length)).toEqual([5, 5, 5, 5, 5, 5, 4]);
    expect(new Set(ids.flat()).size).toBe(34);
    expect(most).toBe(5);
    for (const [entries, rows] of [
      [report.sourceDetails, direct],
      [report.related?.sourceDetails, related],
      [report.bundled?.sourceDetails, bundled],
    ] as const)
      expect(entries).toEqual(
        rows.map(({ osvId }) => ({
          advisoryId: osvId,
          source: source(String(osvId)),
        })),
      );
  });

  it("reads findings of a project five at a time with their own relationship", async () => {
    const direct = Array.from({ length: 5 }, (_, i) =>
      row(`GHSA-${i}`, ["GITHUB_PROJECT"]),
    );
    const { run, lookups } = setup(
      reportBody(direct, [
        row("GHSA-related", ["GITHUB_PROJECT"], [], "RELATED"),
      ]),
    );
    const report = await run();
    expect(
      lookups().map(({ query }) => query.match(/row\d+: advisories/g)?.length),
    ).toEqual([5, 1]);
    expect(lookups()[1]?.query).toContain("relationship: RELATED");
    expect(report.related?.sourceDetails?.[0]?.source).toEqual(
      projectSource("GHSA-related"),
    );
  });

  it("keeps a finding without an ID and asks for nothing", async () => {
    const { run, requests } = setup(reportBody([row(null, [])]));
    expect((await run()).sourceDetails).toEqual([
      { advisoryId: null, source: null },
    ]);
    expect(requests).toHaveLength(1);
  });

  const unavailable = (code: string, retryable: boolean) => ({
    source: null,
    error: {
      code,
      message: `Current source record unavailable (${code}).`,
      retryable,
    },
  });
  it.each<[string, unknown, Omit<VulnerabilitySourceEntry, "advisoryId">]>([
    [
      "no record",
      {
        advisory: null,
        unknownDetails: [reason("NOT_FOUND", false)],
      },
      unavailable("NOT_FOUND", false),
    ],
    [
      "a timeout",
      {
        advisory: null,
        unknownDetails: [reason("TIMEOUT", true)],
      },
      unavailable("TIMEOUT", true),
    ],
    // The finding cites its own ID, and OSV has no record of that.
    [
      "the record of an alias",
      { advisory: source("GHSA-alias"), unknownDetails: [] },
      unavailable("NOT_FOUND", false),
    ],
    [
      "several aliases",
      {
        advisory: null,
        unknownDetails: [reason("AMBIGUOUS_VULNERABILITY_ID", false)],
      },
      unavailable("NOT_FOUND", false),
    ],
    [
      "nothing without a reason",
      { advisory: null, unknownDetails: [] },
      { source: null },
    ],
  ])(
    "explains one unavailable OSV report when OSV has %s",
    async (_, result, expected) => {
      const { run } = setup(
        reportBody([row("CVE-1"), row("CVE-2")]),
        sourcesAnswer({
          data: { vulnerabilityLookup: [result, found("advisory", "CVE-2")] },
        }),
      );
      expect((await run()).sourceDetails).toEqual([
        { advisoryId: "CVE-1", ...expected },
        { advisoryId: "CVE-2", source: source("CVE-2") },
      ]);
    },
  );

  it("fails the request while OSV still prepares a report, as before", async () => {
    const { run } = setup(
      reportBody([row("CVE-1"), row("CVE-2")]),
      sourcesAnswer({
        data: {
          vulnerabilityLookup: [
            {
              advisory: null,
              unknownDetails: [reason("ADVISORY_PREPARING", true)],
            },
            {
              advisory: null,
              unknownDetails: [reason("NOT_FOUND", false)],
            },
          ],
        },
      }),
    );
    // The same error as one that GraphQL reports for the finding itself.
    const direct = setup(
      reportBody([row("GHSA-1", ["GITHUB_PROJECT"])]),
      sourcesAnswer({
        ...rowBody(null),
        errors: [
          failure(
            [
              "packageVulnerabilities",
              "security",
              "row0",
              "entries",
              0,
              "sourceDetails",
            ],
            "ADVISORY_PREPARING",
          ),
        ],
      }),
    );
    const expected = await direct.run().catch((error: unknown) => error);
    const actual = await run().catch((error: unknown) => error);
    expect(actual).toBeInstanceOf(Error);
    expect(actual).toEqual(expected);
  });

  it("explains missing, oversized and unreadable CVE List reports", async () => {
    const ids = ["CVE-1", "CVE-2", "CVE-3", "CVE-4"];
    const { run } = setup(
      reportBody(ids.map((id) => row(id, ["CVE_LIST"]))),
      sourcesAnswer({
        data: {
          vulnerabilityLookup: [
            { cveListDetails: null },
            { cveListDetails: null },
            { cveListDetails: null },
            found("cveListDetails", "CVE-4"),
          ],
        },
        errors: [
          failure(["vulnerabilityLookup", 1, "cveListDetails"], undefined, {
            retryable: false,
            limit: "record",
          }),
          failure(["vulnerabilityLookup", 2, "cveListDetails"]),
        ],
      }),
    );
    const report = await run();
    expect(report.sourceDetails?.slice(0, 3)).toEqual([
      // Null without an error: the CVE List has no such record.
      { advisoryId: "CVE-1", ...unavailable("NOT_FOUND", false) },
      { advisoryId: "CVE-2", ...unavailable("UPSTREAM_ERROR", false) },
      { advisoryId: "CVE-3", ...unavailable("UPSTREAM_ERROR", true) },
    ]);
    expect(report.sourceDetails?.[3]?.source?.osvId).toBe("CVE-4");
    expect(JSON.stringify(report)).not.toContain("Private provider");
  });

  it("keeps the provider facts of an unavailable project report", async () => {
    const { run } = setup(
      reportBody([row("GHSA-1", ["GITHUB_PROJECT"])]),
      sourcesAnswer({
        ...rowBody(null),
        errors: [
          failure(
            [
              "packageVulnerabilities",
              "security",
              "row0",
              "entries",
              0,
              "sourceDetails",
            ],
            "RATE_LIMITED",
            {
              retry_after_ms: 1500,
              rate_limit_scope: "repository_provider",
              token_source: "user",
              repo_url: "https://github.com/example/repo",
              git_ref: null,
            },
          ),
        ],
      }),
    );
    expect((await run()).sourceDetails?.[0]).toEqual({
      advisoryId: "GHSA-1",
      source: null,
      error: {
        ...unavailable("RATE_LIMITED", true).error,
        retryAfterMs: 1500,
        retryAfterSeconds: 1.5,
        rateLimitScope: "repository_provider",
        tokenSource: "user",
        repoUrl: "https://github.com/example/repo",
        gitRef: null,
      },
    });
  });

  it("leaves a report unavailable when its finding left between the requests", async () => {
    const body = {
      data: {
        packageVulnerabilities: { security: { row0: { entries: [] } } },
      },
    };
    const { run } = setup(
      reportBody([row("GHSA-1", ["GITHUB_PROJECT"])]),
      sourcesAnswer(body),
    );
    expect((await run()).sourceDetails).toEqual([
      { advisoryId: "GHSA-1", source: null },
    ]);
  });

  const field = ["vulnerabilityLookup", 0, "cveListDetails"];
  it.each<[string, ReturnType<typeof failure>]>([
    ["another code", failure(field, "FORBIDDEN")],
    ["a child of the report", failure([...field, "details"])],
    ["an unknown position", failure(["vulnerabilityLookup", 1, field[2]!])],
    ["another field", failure(["vulnerabilityLookup", 0, "advisory"])],
    ["the whole lookup", failure(["vulnerabilityLookup"])],
    ["the request", failure(undefined)],
  ])("rejects an error about %s", async (_, problem) => {
    const { run } = setup(
      reportBody([row("CVE-1", ["CVE_LIST"])]),
      sourcesAnswer({
        data: { vulnerabilityLookup: [{ cveListDetails: null }] },
        errors: [problem],
      }),
    );
    await expect(run()).rejects.toBeInstanceOf(Error);
  });

  it("rejects an error on a report that is present", async () => {
    const { run } = setup(
      reportBody([row("CVE-1", ["CVE_LIST"])]),
      sourcesAnswer({
        data: { vulnerabilityLookup: [found("cveListDetails", "CVE-1")] },
        errors: [failure(field)],
      }),
    );
    await expect(run()).rejects.toBeInstanceOf(Error);
  });

  it("reports a refused sign-in as such, with or without other errors and data", async () => {
    const refused = failure(undefined, "UNAUTHORIZED");
    for (const body of [
      { data: null, errors: [refused] },
      {
        data: { vulnerabilityLookup: [{ cveListDetails: null }] },
        errors: [failure(field, "NOT_FOUND"), { message: "other" }, refused],
      },
    ])
      await expect(
        setup(
          reportBody([row("CVE-1", ["CVE_LIST"])]),
          sourcesAnswer(body),
        ).run(),
      ).rejects.toMatchObject({ name: "AuthenticationError" });
  });

  it.each<[string, Publisher, unknown]>([
    ["no data", "OSV", {}],
    ["fewer results", "OSV", { data: { vulnerabilityLookup: [] } }],
    [
      "no report field",
      "OSV",
      { data: { vulnerabilityLookup: [{ unknownDetails: [] }] } },
    ],
    [
      "a report without its schema version",
      "OSV",
      {
        data: {
          vulnerabilityLookup: [
            {
              advisory: { ...source("CVE-1"), schemaVersion: null },
              unknownDetails: [],
            },
          ],
        },
      },
    ],
    [
      "a CVE List report of another ID",
      "CVE_LIST",
      { data: { vulnerabilityLookup: [found("cveListDetails", "CVE-9")] } },
    ],
    [
      "a project report of another ID",
      "GITHUB_PROJECT",
      rowBody(source("GHSA-9")),
    ],
    ["no selected finding", "GITHUB_PROJECT", rowBody()],
  ])("rejects a response with %s", async (_, publisher, body) => {
    const { run } = setup(
      reportBody([row("CVE-1", [publisher])]),
      sourcesAnswer(body),
    );
    await expect(run()).rejects.toBeInstanceOf(
      MalformedPackageIntelligenceResponseError,
    );
  });

  it("starts no further request after one fails", async () => {
    const { run, lookups } = setup(
      reportBody(Array.from({ length: 60 }, (_, i) => row(`OSV-${i}`))),
      async (request) => {
        if (isPage(request)) return undefined;
        if (request.variables.ids?.[0] === "OSV-0") return { data: null };
        await Bun.sleep(5);
        return undefined;
      },
    );
    await expect(run()).rejects.toBeInstanceOf(Error);
    await Bun.sleep(15);
    expect(lookups()).toHaveLength(5);
  });
});
