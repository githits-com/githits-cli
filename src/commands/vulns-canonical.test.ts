import { describe, expect, it, mock } from "bun:test";
import {
  type AdvisoryLookup,
  AdvisoryLookupError,
} from "@githits/core-internal";
import {
  canonicalAdvisoryLookup,
  createMockAdvisoryService,
  defaultAdvisoryLookup,
} from "../../packages/core-internal/src/services/advisory-test-helpers.js";
import { readAdvisoryReports } from "./vulns.js";
import { formatVulns } from "./vulns-format.js";
import { buildVulnsResponse } from "./vulns-response.js";

async function report(lookup: AdvisoryLookup, verbose = false) {
  return readAdvisoryReports(
    [lookup.requestedId],
    verbose,
    createMockAdvisoryService({ lookup: mock(async () => [lookup]) }),
  );
}

describe("canonical advisory outcomes", () => {
  it("keeps verbose publisher claims, providers and truncation separate without numeric severity inference", async () => {
    const lookup = canonicalAdvisoryLookup();
    const a = lookup.advisoryResult!.advisory!;
    a.detailsTruncated = true;
    a.aliases = ["GHSA-related"];
    a.aliasesTruncated = true;
    a.advisoryPublications.truncated = true;
    const first = a.advisoryPublications.entries[0]!;
    first.severity = [
      {
        type: "CVSS_V3",
        score: "CVSS:3.1/AV:N",
        source: null,
        provider: "CNA",
      },
      {
        type: "SEVERITY_LABEL",
        score: "critical",
        source: null,
        provider: null,
      },
    ];
    first.affectedTruncated = true;
    first.affected = [
      {
        provider: "CNA",
        package: null,
        packageName: null,
        vendor: "Vendor",
        product: "Product",
        collectionUrl: null,
        repository: null,
        defaultStatus: "unaffected",
        vulnerableVersionRange: "<2",
        patchedVersions: null,
        ranges: [],
        versions: [],
        versionRules: [
          {
            version: "1",
            versionType: "custom",
            status: "affected",
            lessThan: "2",
            lessThanOrEqual: null,
            changes: [{ at: "1.5", status: "unaffected" }],
          },
        ],
      },
    ];
    const second = structuredClone(first);
    second.sourcePublisher = "GITHUB_PROJECT";
    second.url = "https://example.test/other";
    second.representative = false;
    second.affected![0]!.vulnerableVersionRange = "<3";
    a.advisoryPublications.entries.push(second);
    const results = await report(lookup, true);
    const projected = buildVulnsResponse(results, { verbose: true }).results[0]!
      .advisoryResult!.advisory!;
    const publications = projected.publications.entries;
    expect(publications[0]!.severity).toEqual([
      { type: "CVSS_V3", vector: "CVSS:3.1/AV:N", provider: "CNA" },
      { type: "SEVERITY_LABEL", value: "critical" },
    ]);
    expect(
      publications.map((p) => p.affected![0]!.vulnerableVersionRange),
    ).toEqual(["<2", "<3"]);
    expect(publications[0]!.affected![0]!.versionRules[0]!.changes).toEqual([
      { at: "1.5", status: "unaffected" },
    ]);
    const text = formatVulns(results, { verbose: true, width: 40 });
    expect(text).toContain("Source affected: Product");
    expect(text).toContain("provider: CNA");
    expect(text).toContain("Description truncated");
    expect(text).toContain("More publications omitted");
    expect(text).not.toContain("10.0");
    const compact =
      buildVulnsResponse(results).results[0]!.advisoryResult!.advisory!;
    expect(compact).not.toHaveProperty("explanation");
    expect(compact.publications.entries[0]).not.toHaveProperty("affected");
  });

  it("prints full legacy OSV prose once when it is also the canonical representative", async () => {
    const lookup = canonicalAdvisoryLookup();
    lookup.advisory = structuredClone(defaultAdvisoryLookup.advisory);
    const a = lookup.advisoryResult!.advisory!;
    a.id = lookup.advisory!.osvId;
    a.details = "Full source explanation.";
    a.detailsTruncated = true;
    const p = a.advisoryPublications.entries[0]!;
    p.originalId = a.id;
    p.sourcePublisher = "OSV";
    p.url = "https://rustsec.org/advisories/OSV-example.html";
    a.aliases = lookup.advisory!.aliases!;
    a.publishedAt = lookup.advisory!.publishedAt = "2026-01-01";
    a.modifiedAt = lookup.advisory!.modifiedAt = "2026-02-01";
    p.severity = lookup.advisory!.severity!.map((s) => ({
      ...s,
      provider: null,
    }));
    p.affected = [
      {
        provider: null,
        package: null,
        packageName: null,
        vendor: null,
        product: null,
        collectionUrl: null,
        repository: null,
        defaultStatus: null,
        vulnerableVersionRange: null,
        patchedVersions: null,
        ranges: lookup.advisory!.affected![0]!.ranges,
        versions: lookup.advisory!.affected![0]!.versions,
        versionRules: [],
      },
    ];
    p.references = lookup.advisory!.references;
    const results = await report(lookup, true);
    const text = formatVulns(results, { verbose: true });
    expect(text.match(/Advisory text:/g)).toHaveLength(1);
    expect(text).toContain("Second paragraph.");
    expect(text).not.toContain("Description truncated");
    expect(text).not.toContain(lookup.advisory!.sourceUrl);
    expect(text.match(/CVSS:4.0\/AV:N\/AC:L/g)).toHaveLength(1);
    expect(text.match(/ffff/g)).toHaveLength(1);
    expect(text.match(/Published: 2026-01-01/g)).toHaveLength(1);
    expect(text.match(/Updated: 2026-02-01/g)).toHaveLength(1);
    expect(text).not.toContain("Aliases: CVE-example");
  });

  it("keeps a legacy OSV withdrawal local to its original while the canonical advisory is active", async () => {
    const lookup = canonicalAdvisoryLookup();
    lookup.advisory = structuredClone(defaultAdvisoryLookup.advisory);
    lookup.advisory!.withdrawnAt = "2026-01-02";
    const text = formatVulns(await report(lookup));
    expect(text.split("\n")[0]).not.toContain("WITHDRAWN");
    expect(text).toContain("OSV original withdrawn: 2026-01-02");
  });

  it("describes a checked canonical miss across publishers while retaining the source diagnostic", async () => {
    const lookup = canonicalAdvisoryLookup();
    lookup.advisoryResult = { status: "NOT_FOUND", advisory: null };
    const results = await report(lookup);
    const projected = buildVulnsResponse(results).results[0]!;
    expect(projected.diagnostics![0]!.message).toContain("No OSV");
    expect(projected.diagnostics![0]!.hint).toContain(
      "No retained publisher record",
    );
    expect(formatVulns(results)).toContain("No retained publisher record");
    expect(formatVulns(results)).not.toContain("No OSV");
    lookup.requestedId = "cve-2026-69865";
    expect(
      buildVulnsResponse(await report(lookup)).results[0]!.diagnostics![0]!
        .hint,
    ).toContain("try CVE-2026-69865");
  });
  it.each(["FOUND", "HISTORICAL"])(
    "succeeds with %s and an independent OSV miss in text/JSON",
    async (status) => {
      const lookup = canonicalAdvisoryLookup();
      lookup.advisoryResult!.status = status;
      lookup.advisoryResult!.advisory!.advisoryPublications.entries[0]!.state =
        status === "HISTORICAL" ? "REJECTED" : "ACTIVE";
      const results = await report(lookup);
      const result = buildVulnsResponse(results).results[0]!;
      expect(result.status).toBe("success");
      expect(result.advisoryResult).toMatchObject({
        status,
        advisory: {
          id: lookup.requestedId,
          summary: "Publisher summary",
          publications: { entries: [{ sourcePublisher: "CVE_LIST" }] },
        },
      });
      expect(result.diagnostics![0]).toMatchObject({
        code: "NOT_FOUND",
        section: "ADVISORY",
      });
      expect(result.diagnostics![0]!.hint).toBeUndefined();
      const text = formatVulns(results, { width: 40 });
      expect(text).toContain("Publisher summary");
      expect(text).toContain(
        `https://www.cve.org/CVERecord?id=${lookup.requestedId}`,
      );
      expect(text).not.toContain("NOT_FOUND");
      expect(text).not.toContain("Missing evidence");
      if (status === "HISTORICAL") {
        expect(text).toContain("[HISTORICAL]");
        expect(text).toContain("[REJECTED]");
      }
    },
  );
  it("keeps independent OSV ambiguity diagnostic without failing a resolved result", async () => {
    const lookup = canonicalAdvisoryLookup("CVE-2026-96889");
    lookup.affectedPackages!.coverage.sourceStatus = "AMBIGUOUS";
    lookup.unknownDetails[0] = {
      ...lookup.unknownDetails[0]!,
      code: "AMBIGUOUS_VULNERABILITY_ID",
      message: "Competing OSV aliases",
      candidateIds: ["GHSA-one", "RUSTSEC-two"],
      candidateIdsTruncated: false,
    };
    const results = await report(lookup);
    expect(results[0]!.status).toBe("success");
    expect(
      buildVulnsResponse(results).results[0]!.diagnostics![0]!.candidateIds,
    ).toEqual(["GHSA-one", "RUSTSEC-two"]);
    const text = formatVulns(results);
    expect(text).not.toContain("Choose");
    expect(text).not.toContain("AMBIGUOUS");
  });
  it.each(["NOT_FOUND", "AMBIGUOUS", "INCOMPLETE"])(
    "does not promote canonical %s even with independent evidence",
    async (status) => {
      const lookup = canonicalAdvisoryLookup();
      lookup.advisoryResult = { status, advisory: null };
      expect((await report(lookup))[0]!.status).toBe("error");
      lookup.affectedPackages!.entries = structuredClone(
        defaultAdvisoryLookup.affectedPackages!.entries,
      );
      expect((await report(lookup))[0]!.status).toBe("partial");
    },
  );
  it.each(["TIMEOUT", "ADVISORY_PREPARING", "UPSTREAM_ERROR"])(
    "retains canonical evidence while %s remains a partial failure",
    async (code) => {
      const lookup = canonicalAdvisoryLookup();
      lookup.unknownDetails[0]!.code = code;
      lookup.affectedPackages!.coverage.sourceStatus = "UNAVAILABLE";
      const results = await report(lookup);
      expect(results[0]!.status).toBe("partial");
      expect(formatVulns(results).indexOf("Publisher summary")).toBeLessThan(
        formatVulns(results).indexOf(code),
      );
    },
  );
  it("keeps project ranges and source patches under their compact publication", async () => {
    const lookup = canonicalAdvisoryLookup("GHSA-ccrm-fj5w-46ch");
    const p = lookup.advisoryResult!.advisory!.advisoryPublications.entries[0]!;
    p.sourcePublisher = "GITHUB_PROJECT";
    p.url =
      "https://github.com/openemr/openemr/security/advisories/GHSA-ccrm-fj5w-46ch";
    lookup.githubProjectRecords = [
      {
        osvId: lookup.requestedId,
        sourceUrl: p.url,
        summary: "Publisher summary",
        withdrawnAt: null,
        affected: [
          {
            package: { ecosystem: "", name: "OpenEMR" },
            vulnerableVersionRange: "< 8.6.0",
            patchedVersions: "8.6.0",
          },
        ],
      },
    ];
    lookup.advisoryResult!.advisory!.advisoryPublications.entries.push({
      ...p,
      sourcePublisher: "OSV",
      representative: false,
    });
    const results = await report(lookup);
    const text = formatVulns(results);
    expect(text).toContain("OpenEMR < 8.6.0 | source-reported patches: 8.6.0");
    expect(text.match(/OpenEMR < 8\.6\.0/g)).toHaveLength(1);
    expect(text.split(p.url)).toHaveLength(3);
    expect(
      buildVulnsResponse(results).results[0]!.githubProjectRecords,
    ).toHaveLength(1);
  });
  it("retains ordered inputs, canonical identity and prior package pages on continuation failure", async () => {
    const lookup = canonicalAdvisoryLookup("alias");
    lookup.advisoryResult!.advisory!.id = "resolved";
    lookup.affectedPackages!.entries = structuredClone(
      defaultAdvisoryLookup.affectedPackages!.entries,
    );
    lookup.affectedPackages!.pageInfo = {
      totalCount: 2,
      hasNextPage: true,
      endCursor: "opaque",
    };
    const service = createMockAdvisoryService({
      lookup: mock(async ([id], _verbose, after) => {
        if (after)
          throw new AdvisoryLookupError(
            "TIMEOUT",
            "Later page unavailable",
            true,
          );
        return [{ ...structuredClone(lookup), requestedId: id! }];
      }),
    });
    const results = await readAdvisoryReports(
      [" alias ", "bad id", "alias"],
      false,
      service,
    );
    expect(results.map((r) => r.inputId)).toEqual([
      " alias ",
      "bad id",
      "alias",
    ]);
    expect(results.map((r) => r.status)).toEqual([
      "partial",
      "error",
      "partial",
    ]);
    const projected = buildVulnsResponse(results).results[0]!;
    expect(projected.packages).toHaveLength(1);
    expect(projected.coverage).toMatchObject({ complete: false, returned: 1 });
    expect(projected.advisoryResult!.advisory!.id).toBe("resolved");
    expect(formatVulns(results)).toContain("Resolved advisory: resolved");
  });
});
