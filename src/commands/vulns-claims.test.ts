import { describe, expect, it, mock } from "bun:test";
import type { AdvisoryLookup } from "@githits/core-internal";
import denseGroups from "../../crates/githits-api/tests/fixtures/dense-publisher-claim-groups.json";
import groups from "../../crates/githits-api/tests/fixtures/publisher-claim-groups.json";
import { parseAdvisoryLookups } from "../../packages/core-internal/src/services/advisory-lookup-schema.js";
import {
  canonicalAdvisoryLookup,
  createMockAdvisoryService,
  defaultAdvisoryLookup,
} from "../../packages/core-internal/src/services/advisory-test-helpers.js";
import { readAdvisoryReports } from "./vulns.js";
import { formatVulns } from "./vulns-format.js";
import { publisherName } from "./vulns-publication-format.js";
import { buildVulnsResponse } from "./vulns-response.js";

// The same REST fixture qualifies both transports; only wire casing differs.
function graphql(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(graphql);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()),
        k === "source_publisher" && v === "cve_list" ? "CVE_LIST" : graphql(v),
      ]),
    );
  return value;
}
function lookup(group: unknown, mixed = false): AdvisoryLookup {
  const page = canonicalAdvisoryLookup();
  page.requestedId = "CVE-2026-146661";
  page.advisoryResult!.advisory!.id = page.requestedId;
  page.advisoryResult!.advisory!.advisoryPublications.entries[0]!.originalId =
    page.requestedId;
  page.advisoryResult!.advisory!.advisoryPublications.entries[0]!.url =
    `https://www.cve.org/CVERecord?id=${page.requestedId}`;
  const selected = graphql(group) as NonNullable<
    AdvisoryLookup["affectedPackages"]
  >["entries"][number];
  if (mixed)
    selected.advisories = structuredClone(
      defaultAdvisoryLookup.affectedPackages!.entries[0]!.advisories,
    );
  page.affectedPackages!.entries = [selected];
  page.affectedPackages!.pageInfo.totalCount = 1;
  return page;
}

describe("package publisher claims", () => {
  it.each(["constructor", "toString", "__proto__", "future_publisher"])(
    "keeps open publisher names verbatim: %s",
    (publisher) => {
      expect(publisherName(publisher)).toBe(publisher);
      const page = lookup(groups.claimOnly);
      page.advisoryResult!.advisory!.advisoryPublications
        .entries[0]!.sourcePublisher = publisher;
      page.affectedPackages!.entries[0]!.publisherClaims!
        .entries[0]!.sourcePublisher = publisher;
      const text = formatVulns(
        [{ inputId: page.requestedId, status: "success", lookup: page }],
        { width: 40 },
      ).replace(/\s+/g, " ");
      expect(text).toContain(`${publisher}: https://www.cve.org/`);
      expect(text).toContain(`${publisher}: affected >=0.2.0 <0.2.1`);
    },
  );
  it("keeps a repeated current continuation failure retryable after prior-page deduplication", async () => {
    const first = lookup(groups.claimOnly);
    first.affectedPackages!.pageInfo = {
      totalCount: 3,
      hasNextPage: true,
      endCursor: "second",
    };
    const second = lookup(groups.complex);
    second.affectedPackages!.pageInfo = {
      totalCount: 3,
      hasNextPage: true,
      endCursor: "third",
    };
    second.unknownDetails = [
      {
        section: "AFFECTED_PACKAGES",
        code: "CLAIM_DETAIL_UNAVAILABLE",
        message: "Could not reopen original.",
        retryable: true,
        candidateIds: null,
        candidateIdsTruncated: null,
      },
    ];
    const third = { ...structuredClone(second), affectedPackages: null };
    const service = createMockAdvisoryService({
      lookup: mock(async (_, __, after) => [
        after === "third" ? third : after === "second" ? second : first,
      ]),
    });
    const results = await readAdvisoryReports(
      [first.requestedId],
      false,
      service,
    );
    const report = buildVulnsResponse(results).results[0]!;
    expect(report.status).toBe("partial");
    expect(report.coverage!.complete).toBe(false);
    expect(report.packages).toHaveLength(2);
    expect(report.diagnostics![0]).toMatchObject({
      code: "CLAIM_DETAIL_UNAVAILABLE",
      retryable: true,
      section: "AFFECTED_PACKAGES",
    });
    expect(
      report.diagnostics!.some((d) => d.code === "INCOMPLETE_PACKAGES"),
    ).toBe(false);
    expect(service.lookup).toHaveBeenCalledTimes(3);
  });
  it.each([false, true])(
    "drains the real fourteen-group control in backend order (verbose=%s)",
    async (verbose) => {
      let request = 0;
      const service = createMockAdvisoryService({
        lookup: mock(async (_, __, after) => {
          expect(after).toBe(request === 0 ? undefined : `page-${request}`);
          const page = lookup(groups.claimOnly);
          page.requestedId = "CVE-2026-138026";
          const entries = denseGroups
            .slice(request * 5, request * 5 + 5)
            .map((g) => graphql(g)) as NonNullable<
            AdvisoryLookup["affectedPackages"]
          >["entries"];
          request += 1;
          page.affectedPackages!.entries = entries;
          page.affectedPackages!.pageInfo = {
            totalCount: 14,
            hasNextPage: request < 3,
            endCursor: `page-${request}`,
          };
          return [page];
        }),
      });
      const results = await readAdvisoryReports(
        ["CVE-2026-138026"],
        verbose,
        service,
      );
      const packages = buildVulnsResponse(results, { verbose }).results[0]!
        .packages!;
      expect(results[0]!.status).toBe("success");
      expect(packages.map((p) => p.target)).toEqual(
        denseGroups.map((g) => `npm:${g.package.name}`),
      );
      expect(packages.map((p) => p.publisherClaims)).toEqual(
        denseGroups.map(
          (g) =>
            (
              graphql(g) as NonNullable<
                AdvisoryLookup["affectedPackages"]
              >["entries"][number]
            ).publisherClaims,
        ),
      );
      expect(service.lookup).toHaveBeenCalledTimes(3);
    },
  );
  it("prints identical canonical and OSV prose once without dropping either JSON original", async () => {
    const page = lookup(groups.claimOnly);
    page.advisory = structuredClone(defaultAdvisoryLookup.advisory);
    page.advisory!.details = page.advisoryResult!.advisory!.details =
      "Identical original prose.";
    const results = [
      { inputId: page.requestedId, status: "success" as const, lookup: page },
    ];
    expect(
      formatVulns(results, { verbose: true }).match(
        /Identical original prose\./g,
      ),
    ).toHaveLength(1);
    const report = buildVulnsResponse(results, { verbose: true }).results[0]!;
    expect(report.advisory!.explanation).toBe("Identical original prose.");
    expect(report.advisoryResult!.advisory!.explanation).toBe(
      "Identical original prose.",
    );
  });
  for (const [name, group] of Object.entries(groups)) {
    it.each([false, true])(
      `preserves ${name} raw claims alongside existing evidence (verbose=%s)`,
      async (verbose) => {
        for (const mixed of [false, true]) {
          const page = lookup(group, mixed);
          expect(parseAdvisoryLookups([page], verbose, false)).toBeDefined();
          const results = await readAdvisoryReports(
            [page.requestedId],
            verbose,
            createMockAdvisoryService({ lookup: mock(async () => [page]) }),
          );
          const pkg = buildVulnsResponse(results, { verbose }).results[0]!
            .packages![0]!;
          expect(pkg.publisherClaims).toEqual(
            page.affectedPackages!.entries[0]!.publisherClaims,
          );
          expect(pkg.evidence.length > 0).toBe(mixed);
          const text = formatVulns(results, { verbose, width: 40 });
          const flat = text.replace(/\s+/g, " ");
          expect(text).toContain("pypi:chessimg2pos");
          if (name === "claimOnly" || name === "complex") {
            if (verbose) {
              expect(flat).toContain(
                "Publisher claim: CVE List CVE-2026-146661",
              );
              expect(text).toContain("from 0.2.0 (inclusive)");
              expect(text).toContain("before 0.2.1 (exclusive)");
              expect(text).toContain("Provider: VulnCheck");
            } else {
              expect(text).toContain("    CVE List: affected >=0.2.0 <0.2.1\n");
              expect(text).not.toContain("Provider: VulnCheck");
              expect(text).not.toContain("Default status:");
              expect(text).not.toContain("scheme:");
            }
            expect(text).not.toContain("Affected: unknown");
            expect(text).toContain(
              "https://www.cve.org/CVERecord?id=CVE-2026-146661",
            );
          } else expect(flat).not.toContain("affected >=0.2.0 <0.2.1");
          if (name === "complex") {
            expect(flat).toContain(
              "Source response omitted publisher claims or original details.",
            );
            expect(text).toContain("https://example.test/second");
            if (verbose) {
              expect(text).toContain("Original detail unavailable.");
              expect(flat).toContain("through release-z (inclusive)");
              expect(text).toContain("At release-d: affected");
            } else {
              expect(flat).toContain("(+2 rules, see --verbose)");
              expect(flat).toContain(
                "future_publisher CVE-2026-146661: claim detail unavailable",
              );
              expect(text).not.toContain("release-z");
              expect(text).not.toContain("At release-d");
            }
          }
        }
      },
    );
  }
  it("retains page-two pathless claim-detail diagnostics and group order", async () => {
    const first = lookup(groups.claimOnly);
    first.affectedPackages!.pageInfo = {
      totalCount: 2,
      hasNextPage: true,
      endCursor: "next",
    };
    const second = lookup(groups.complex);
    second.affectedPackages!.entries[0]!.package.name = "second";
    second.affectedPackages!.pageInfo = {
      totalCount: 2,
      hasNextPage: false,
      endCursor: "last",
    };
    second.unknownDetails = [
      {
        section: "AFFECTED_PACKAGES",
        code: "CLAIM_DETAIL_UNAVAILABLE",
        message: "Could not reopen original.",
        retryable: true,
        candidateIds: null,
        candidateIdsTruncated: null,
      },
    ];
    const service = createMockAdvisoryService({
      lookup: mock(async (_, __, after) => [after ? second : first]),
    });
    const results = await readAdvisoryReports(
      [first.requestedId],
      false,
      service,
    );
    const report = buildVulnsResponse(results).results[0]!;
    expect(report.status).toBe("partial");
    expect(report.packages!.map((p) => p.target)).toEqual([
      "pypi:chessimg2pos",
      "pypi:second",
    ]);
    expect(report.packages![1]!.publisherClaims).toEqual(
      second.affectedPackages!.entries[0]!.publisherClaims,
    );
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "CLAIM_DETAIL_UNAVAILABLE",
        section: "AFFECTED_PACKAGES",
        retryable: true,
      }),
    );
    expect(service.lookup).toHaveBeenCalledTimes(2);
  });
  it("bounds compact claims and rules while verbose and JSON keep the complete sequence", async () => {
    const page = lookup(groups.complex);
    const claims = page.affectedPackages!.entries[0]!.publisherClaims!;
    const claim = claims.entries[0]!;
    claim.affected!.versionRules[0]!.lessThan = null;
    claim.affected!.versionRules[0]!.lessThanOrEqual = "0.2.1";
    claim.affected!.versionRules[0]!.changes = Array.from(
      { length: 11 },
      (_, i) => ({ at: `change-${i}`, status: "affected" }),
    );
    claim.affected!.versionRules.push(
      ...Array.from({ length: 5 }, (_, i) => ({
        ...claim.affected!.versionRules[0]!,
        version: `tail-${i}`,
      })),
    );
    claim.affected!.versionRules.unshift({
      ...claim.affected!.versionRules[0]!,
      version: "earlier",
      status: "unaffected",
    });
    claims.entries.push(
      ...Array.from({ length: 5 }, (_, i) => ({
        ...claim,
        originalId: `tail-claim-${i}`,
      })),
    );
    const results = [
      { inputId: page.requestedId, status: "success" as const, lookup: page },
    ];
    const compact = formatVulns(results).replace(/\s+/g, " ");
    expect(compact).not.toContain("tail-4");
    expect(compact).not.toContain("earlier");
    expect(compact).toContain(
      "CVE List: initially affected >=0.2.0 <=0.2.1 (status changes, +8 rules, see --verbose)",
    );
    expect(compact).not.toContain("At change-0");
    expect(formatVulns(results, { verbose: true })).toContain(
      "At change-10: affected",
    );
    expect(formatVulns(results, { verbose: true })).toContain("tail-4");
    expect(formatVulns(results, { verbose: true })).toContain("tail-claim-4");
    expect(
      buildVulnsResponse(results).results[0]!.packages![0]!.publisherClaims,
    ).toEqual(claims);
  });
});
