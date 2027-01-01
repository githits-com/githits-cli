import { describe, expect, it, mock } from "bun:test";
import {
  canonicalAdvisoryLookup,
  createMockAdvisoryService,
  defaultAdvisoryLookup,
} from "../../packages/core-internal/src/services/advisory-test-helpers.js";
import { readAdvisoryReports } from "./vulns.js";
import { formatVulns } from "./vulns-format.js";
import { buildVulnsResponse } from "./vulns-response.js";

function originalLookup() {
  const lookup = canonicalAdvisoryLookup();
  lookup.advisory = structuredClone(defaultAdvisoryLookup.advisory);
  const a = lookup.advisoryResult!.advisory!;
  const osv = lookup.advisory!;
  a.id = osv.osvId;
  a.details = osv.details;
  a.publishedAt = osv.publishedAt;
  a.modifiedAt = osv.modifiedAt;
  const p = a.advisoryPublications.entries[0]!;
  p.sourcePublisher = "OSV";
  p.originalId = osv.osvId;
  p.severity = osv.severity!.map((s) => ({ ...s, provider: null }));
  p.references = structuredClone(osv.references);
  p.affected = osv.affected!.map((entry) => ({
    package: structuredClone(entry.package),
    ranges: structuredClone(entry.ranges),
    versions: [...entry.versions],
    provider: null,
    packageName: null,
    vendor: null,
    product: null,
    collectionUrl: null,
    repository: null,
    defaultStatus: null,
    vulnerableVersionRange: null,
    patchedVersions: null,
    versionRules: [],
  }));
  return lookup;
}
async function reports(
  lookup: ReturnType<typeof canonicalAdvisoryLookup>,
  verbose = true,
) {
  const result = await readAdvisoryReports(
    [lookup.requestedId],
    verbose,
    createMockAdvisoryService({ lookup: mock(async () => [lookup]) }),
  );
  return {
    result,
    report: buildVulnsResponse(result, { verbose }).results[0]!,
  };
}

describe("publication projection", () => {
  it("references a matching OSV payload once while keeping legacy package indexes resolvable", async () => {
    const lookup = originalLookup();
    lookup.affectedPackages = structuredClone(
      defaultAdvisoryLookup.affectedPackages,
    );
    lookup.affectedPackages!.entries[0]!.sourceEvidence = {
      osvId: lookup.advisory!.osvId,
      sourceUrl: lookup.advisory!.sourceUrl,
      modifiedAt: lookup.advisory!.modifiedAt,
      withdrawnAt: null,
      affected: lookup.advisory!.affected,
      affectedVersionRanges: [],
      fixedInVersions: [],
      affectedVersionDisplay: { ranges: [], totalCount: 0, truncated: false },
      contentSafety: { filtered: false, modifications: [] },
    };
    const { report } = await reports(lookup);
    const a = report.advisoryResult!.advisory!;
    const p = a.publications.entries[0]!;
    expect(p.detailsRef).toBe("advisory");
    expect(p).not.toHaveProperty("affected");
    expect(p).not.toHaveProperty("severity");
    expect(p).not.toHaveProperty("references");
    expect(a).not.toHaveProperty("explanation");
    expect(a).not.toHaveProperty("modifiedAt");
    expect(report.advisory!.explanation).toBe(lookup.advisory!.details!);
    const indices =
      report.packages![0]!.evidence[0]!.details![0]!.advisoryAffectedIndexes!;
    expect(indices.map((i) => report.advisory!.originalAffected![i])).toEqual(
      report.advisory!.originalAffected!,
    );
  });
  it("prints the link of a served Packagist record once and references its payload", async () => {
    const id = "PKSA-jjqm-t5jj-c2r4";
    const url = `https://packagist.org/security-advisories/${id}`;
    const lookup = originalLookup();
    lookup.requestedId = id;
    lookup.advisory!.osvId = id;
    lookup.advisory!.sourceUrl = url;
    const a = lookup.advisoryResult!.advisory!;
    a.id = id;
    Object.assign(a.advisoryPublications.entries[0]!, {
      sourcePublisher: "PACKAGIST",
      originalId: id,
      url,
    });
    for (const verbose of [false, true]) {
      const { result, report } = await reports(lookup, verbose);
      const text = formatVulns(result, { verbose, width: 120 });
      expect(text.split(url)).toHaveLength(2);
      expect(text).toContain(`Packagist: ${url}`);
      expect(
        report.advisoryResult!.advisory!.publications.entries[0]!.detailsRef,
      ).toBe(verbose ? "advisory" : undefined);
    }
  });
  it("keeps the OSV link and payload when another publisher uses the same ID", async () => {
    const lookup = originalLookup();
    const p = lookup.advisoryResult!.advisory!.advisoryPublications.entries[0]!;
    p.sourcePublisher = "CVE_LIST";
    p.url = "https://www.cve.org/CVERecord?id=CVE-example";
    const { result, report } = await reports(lookup);
    expect(
      report.advisoryResult!.advisory!.publications.entries[0]!.detailsRef,
    ).toBeUndefined();
    const text = formatVulns(result, { verbose: true, width: 120 });
    expect(text.split(lookup.advisory!.sourceUrl)).toHaveLength(2);
    expect(text).toContain(p.url);
  });
  it.each(["severity", "references", "affected"] as const)(
    "keeps a differing same-ID %s observation inline",
    async (field) => {
      const lookup = originalLookup();
      const p =
        lookup.advisoryResult!.advisory!.advisoryPublications.entries[0]!;
      if (field === "severity")
        p.severity![0]!.score = "source-specific-vector";
      if (field === "references")
        p.references!.push({ type: "WEB", url: "https://example.test/other" });
      if (field === "affected")
        p.affected![0]!.ranges[0]!.events[0]!.introduced = "different-boundary";
      const { report } = await reports(lookup);
      expect(
        report.advisoryResult!.advisory!.publications.entries[0]!.detailsRef,
      ).toBeUndefined();
      expect(
        report.advisoryResult!.advisory!.publications.entries[0]![field],
      ).toBeDefined();
      expect(report.advisory!.explanation).toBe(lookup.advisory!.details!);
    },
  );
  it("uses producer-marked prefixes without dropping bound facts or full source text", async () => {
    const lookup = originalLookup();
    lookup.advisory!.references!.push({
      type: "WEB",
      url: "https://example.test/full",
    });
    const a = lookup.advisoryResult!.advisory!;
    const p = a.advisoryPublications.entries[0]!;
    p.referencesTruncated = true;
    a.details = lookup.advisory!.details!.slice(0, 10);
    a.detailsTruncated = true;
    const { report } = await reports(lookup);
    expect(
      report.advisoryResult!.advisory!.publications.entries[0],
    ).toMatchObject({ detailsRef: "advisory", referencesTruncated: true });
    expect(report.advisoryResult!.advisory!.detailsTruncated).toBe(true);
    expect(report.advisory!.references).toHaveLength(2);
    expect(report.advisory!.explanation).toContain("Second paragraph");
  });
  it("labels a retained bounded description even when inventories reference full OSV", async () => {
    const lookup = originalLookup();
    const a = lookup.advisoryResult!.advisory!;
    a.details = "Different bounded description";
    a.detailsTruncated = true;
    const { report, result } = await reports(lookup);
    expect(
      report.advisoryResult!.advisory!.publications.entries[0]!.detailsRef,
    ).toBe("advisory");
    const text = formatVulns(result, { verbose: true, width: 120 });
    expect(text).toContain("Different bounded description");
    expect(text).toContain("Description truncated; open OSV");
    expect(text).toContain("Second paragraph.");
    expect(report.advisory!.explanation).toBe(lookup.advisory!.details!);
  });
  it("does not replace unmarked prefixes, reordered facts or checked empty inventories", async () => {
    for (const mode of ["unmarked", "reordered", "empty"] as const) {
      const lookup = originalLookup();
      lookup.advisory!.references!.push({
        type: "WEB",
        url: "https://example.test/second",
      });
      const p =
        lookup.advisoryResult!.advisory!.advisoryPublications.entries[0]!;
      if (mode === "reordered")
        p.references = [...lookup.advisory!.references!].reverse();
      if (mode === "empty") {
        p.affected = [];
        p.affectedTruncated = true;
      }
      expect(
        (await reports(lookup)).report.advisoryResult!.advisory!.publications
          .entries[0]!.detailsRef,
      ).toBeUndefined();
    }
  });
  it("keeps contradictory original lifecycle observations independent", async () => {
    for (const withdrawn of [false, true]) {
      const lookup = originalLookup();
      lookup.advisory!.withdrawnAt = withdrawn ? "2026-01-01" : null;
      lookup.advisoryResult!.advisory!.advisoryPublications.entries[0]!.state =
        withdrawn ? "ACTIVE" : "WITHDRAWN";
      const before = structuredClone(lookup);
      const { report } = await reports(lookup);
      expect(
        report.advisoryResult!.advisory!.publications.entries[0]!.detailsRef,
      ).toBeUndefined();
      expect(lookup).toEqual(before);
    }
  });
  it("distinguishes fetched empty inventories from compact fields not fetched", async () => {
    const lookup = canonicalAdvisoryLookup();
    const compact = (await reports(lookup, false)).report.advisoryResult!
      .advisory!.publications.entries[0]!;
    const full = (await reports(lookup)).report.advisoryResult!.advisory!
      .publications.entries[0]!;
    expect(compact).not.toHaveProperty("affected");
    expect(compact).not.toHaveProperty("severity");
    expect(compact).not.toHaveProperty("references");
    expect(full.affected).toEqual([]);
    expect(full.severity).toEqual([]);
    expect(full.references).toEqual([]);
  });
  it("names Packagist as a publisher and keeps its code in JSON", async () => {
    const lookup = canonicalAdvisoryLookup("GHSA-one");
    const p = lookup.advisoryResult!.advisory!.advisoryPublications.entries[0]!;
    p.sourcePublisher = "PACKAGIST";
    p.originalId = "PKSA-one";
    p.url = "https://packagist.org/security-advisories/PKSA-one";
    const { report, result } = await reports(lookup);
    expect(
      report.advisoryResult!.advisory!.publications.entries[0]!.sourcePublisher,
    ).toBe("PACKAGIST");
    expect(formatVulns(result, { verbose: false, width: 120 })).toContain(
      `Packagist PKSA-one: ${p.url}`,
    );
  });
  it("folds matching project facts, summary and withdrawal into their publication", async () => {
    const lookup = canonicalAdvisoryLookup("GHSA-one");
    const p = lookup.advisoryResult!.advisory!.advisoryPublications.entries[0]!;
    p.sourcePublisher = "GITHUB_PROJECT";
    p.representative = false;
    p.state = "WITHDRAWN";
    const affected = {
      package: { ecosystem: "npm", name: "demo" },
      vulnerableVersionRange: "<2",
      patchedVersions: "2",
    };
    lookup.githubProjectRecords = [
      {
        osvId: "GHSA-one",
        sourceUrl: p.url,
        summary: "Independent project summary",
        withdrawnAt: "2026-01-02",
        affected: [affected],
      },
    ];
    p.affected = [
      {
        ...affected,
        package: { ...affected.package, purl: null },
        provider: null,
        packageName: null,
        vendor: null,
        product: null,
        collectionUrl: null,
        repository: null,
        defaultStatus: null,
        ranges: [],
        versions: [],
        versionRules: [],
      },
    ];
    for (const verbose of [false, true]) {
      const { report } = await reports(lookup, verbose);
      expect(report.githubProjectRecords).toBeUndefined();
      const projected =
        report.advisoryResult!.advisory!.publications.entries[0]!;
      expect(projected).toMatchObject({
        summary: "Independent project summary",
        withdrawnAt: "2026-01-02",
        affected: [affected],
      });
      expect(projected.affected![0]).not.toHaveProperty("provider");
      expect(projected.affected![0]).not.toHaveProperty("ranges");
    }
    const other = structuredClone(lookup.githubProjectRecords![0]!);
    other.affected[0]!.vulnerableVersionRange = "<3";
    lookup.githubProjectRecords!.push(other);
    const compact = (await reports(lookup, false)).report;
    expect(
      compact.advisoryResult!.advisory!.publications.entries[0]!.affected![0]!
        .vulnerableVersionRange,
    ).toBe("<2");
    expect(
      compact.githubProjectRecords![0]!.affected[0]!.vulnerableVersionRange,
    ).toBe("<3");
    lookup.githubProjectRecords!.pop();
    p.affected[0]!.patchedVersions = "3";
    expect((await reports(lookup)).report.githubProjectRecords).toHaveLength(1);
  });
  it("puts package evidence before bounded source previews and keeps every declaration in JSON", async () => {
    const lookup = canonicalAdvisoryLookup();
    lookup.affectedPackages!.entries = structuredClone(
      defaultAdvisoryLookup.affectedPackages!.entries,
    );
    lookup.affectedPackages!.pageInfo.totalCount = 1;
    const p = lookup.advisoryResult!.advisory!.advisoryPublications.entries[0]!;
    p.affected = Array.from({ length: 10 }, (_, i) => ({
      provider: "CNA",
      package: null,
      packageName: "source-product",
      vendor: "Vendor",
      product: `Product ${i}`,
      collectionUrl: "https://example.test/products",
      repository: null,
      defaultStatus: "unaffected",
      vulnerableVersionRange: null,
      patchedVersions: i === 0 ? "" : null,
      ranges: [],
      versions: [],
      versionRules: [
        {
          version: `${i}`,
          versionType: "custom",
          status: "affected",
          lessThan: `${i + 1}`,
          lessThanOrEqual: null,
          changes: [],
        },
      ],
    }));
    const { report, result } = await reports(lookup);
    const declarations =
      report.advisoryResult!.advisory!.publications.entries[0]!.affected!;
    expect(declarations).toHaveLength(10);
    expect(declarations.map((a) => a.versionRules![0]!.version)).toEqual(
      Array.from({ length: 10 }, (_, i) => `${i}`),
    );
    expect(declarations[0]!.patchedVersions).toBe("");
    const text = formatVulns(result, { verbose: true, width: 80 });
    expect(text.indexOf("npm:minimatch")).toBeLessThan(
      text.indexOf("Affected: source-product"),
    );
    expect(text).toContain("7 more declarations; use --verbose --json.");
    expect(text).not.toContain("Product 9");
    expect(text.match(/https:\/\/example.test\/products/g)).toHaveLength(1);
  });
});

it("keeps range event sequences whole in both original and publication previews", async () => {
  for (const publication of [false, true])
    for (const count of [4, 11]) {
      const lookup = originalLookup();
      const events = Array.from({ length: count }, (_, i) => ({
        introduced: i % 2 ? null : `sequence-${i}`,
        fixed: i % 2 ? `sequence-${i}` : null,
        lastAffected: null,
        limit: null,
      }));
      if (publication) {
        lookup.advisory = null;
        lookup.advisoryResult!.advisory!.advisoryPublications.entries[0]!
          .affected![0]!.ranges[0]!.events = events;
      } else lookup.advisory!.affected![0]!.ranges[0]!.events = events;
      const changes = Array.from({ length: count }, (_, i) => ({
        at: `change-${i}`,
        status: i % 2 ? "unaffected" : "affected",
      }));
      lookup.advisoryResult!.advisory!.advisoryPublications.entries[0]!
        .affected![0]!.versionRules = [
        {
          version: "0",
          versionType: "custom",
          status: "affected",
          lessThan: null,
          lessThanOrEqual: null,
          changes,
        },
      ];
      const { result, report } = await reports(lookup);
      const text = formatVulns(result, { verbose: true, width: 120 });
      if (count === 4) {
        expect(text).toContain("fixed: sequence-3");
        expect(text).toContain("At change-3: unaffected");
      } else {
        expect(text).toContain("11 events omitted as one sequence");
        expect(text).not.toContain("sequence-0");
        expect(text).toContain("11 changes omitted as one sequence");
        expect(text).not.toContain("At change-0");
      }
      expect(
        report.advisoryResult!.advisory!.publications.entries[0]!.affected![0]!
          .versionRules![0]!.changes,
      ).toEqual(changes);
      const original = publication
        ? report.advisoryResult!.advisory!.publications.entries[0]!.affected![0]
        : report.advisory!.originalAffected![0];
      expect(original!.ranges![0]!.events).toEqual(
        events.map((e) =>
          Object.fromEntries(Object.entries(e).filter(([, v]) => v !== null)),
        ),
      );
    }
});

it("does not claim an empty package mapping when coverage is unavailable", async () => {
  const lookup = canonicalAdvisoryLookup();
  lookup.affectedPackages!.coverage.localStatus = "UNAVAILABLE";
  const { result } = await reports(lookup, false);
  const text = formatVulns(result);
  expect(text).toContain("0 packages");
  expect(text).not.toContain("no mapped packages");
});
