import { expect, it, spyOn } from "bun:test";
import type {
  ChangelogEntryDetail,
  DependencyLimitation,
  PackageReleaseProvenance,
} from "@githits/core-internal";
import { pkgChangelogAction } from "../commands/pkg/changelog.js";
import { pkgDepsAction } from "../commands/pkg/deps.js";
import { pkgInfoAction } from "../commands/pkg/info.js";
import { pkgUpgradeReviewAction } from "../commands/pkg/upgrade-review.js";
import { pkgVulnsAction } from "../commands/pkg/vulns.js";
import {
  createMockPackageIntelligenceService,
  defaultPackageUpgradeReviewResponse,
} from "../services/test-helpers.js";
import { createParityMcpTool } from "./parity-test-helpers.js";

const name = "istio.io/istio";
const version = "1.31.4";
const target = `go:${name}@${version}`;
const tag = {
  kind: "REPOSITORY_TAG",
  repoUrl: "https://github.com/istio/istio",
  gitRef: "refs/tags/1.31.4",
  commitSha: "a079f649cbcb984cd8d9330699e165b89ff1f6a1",
} as const;
const currentTag = {
  ...tag,
  gitRef: "refs/tags/1.31.3",
  commitSha: "08b466bfed3c12027e54dd915aa995947e768c6c",
} as const;
const registry = {
  kind: "REGISTRY",
  repoUrl: null,
  gitRef: null,
  commitSha: null,
} as const;
const releaseGap = {
  check: "release_metadata",
  reason: "repository_tag",
  message: `GitHits checked repository tag 1.31.4 (${tag.commitSha}). Go has no module publication for this release.`,
  nextStep: "Repository vulnerability coverage is incomplete. Retry the check.",
};

function fixtures(
  releaseProvenance: PackageReleaseProvenance | null,
  currentReleaseProvenance = releaseProvenance === tag
    ? currentTag
    : releaseProvenance,
) {
  const pkg = { name, registry: "GO", version };
  const coverageGaps = releaseProvenance === registry ? [] : [releaseGap];
  const summary = {
    package: pkg,
    requestedVersion: version,
    releaseProvenance,
    security: { vulnerabilityCount: 0, coverageGaps },
  };
  const review = defaultPackageUpgradeReviewResponse.reviews[0]!;
  return createMockPackageIntelligenceService({
    packageSummary: async () => summary,
    packageSummaryBatch: async ({ targets }) =>
      targets.map(() => ({ info: summary })),
    packageVulnerabilities: async () => ({
      package: pkg,
      releaseProvenance,
      security: {
        affectedVulnerabilityCount: 0,
        nonAffectingVulnerabilityCount: 0,
        allVulnerabilityCount: 0,
        coverageGaps,
      },
    }),
    packageVulnerabilitiesBatch: async ({ targets }) =>
      targets.map(() => ({
        releaseProvenance,
        assessment: {
          version,
          assessmentStatus: "not_assessed",
          assessmentComplete: false,
          assessmentReasons: [],
          coverageGaps,
          affectedVulnerabilityCount: 0,
          unknownVulnerabilityCount: 0,
          upgradePaths: [],
          findings: [],
        },
      })),
    packageChangelog: async ({ version }) => ({
      releaseProvenance: version ? releaseProvenance : null,
      entries: [{ version, hasChangelog: false }],
    }),
    packageUpgradeReview: async () => ({
      summary: defaultPackageUpgradeReviewResponse.summary,
      reviews: [
        {
          ...review,
          registry: "GO",
          name,
          currentVersion: "1.31.3",
          targetVersion: version,
          versionDelta: "PATCH",
          currentReleaseProvenance,
          targetReleaseProvenance: releaseProvenance,
          security: {
            ...review.security,
            current: undefined,
            target: undefined,
          },
        },
      ],
    }),
  });
}

async function captureCli(action: () => Promise<void>): Promise<string> {
  const chunks: string[] = [];
  const stdout = spyOn(process.stdout, "write").mockImplementation((chunk) => {
    chunks.push(String(chunk));
    return true;
  });
  const log = spyOn(console, "log").mockImplementation((value) => {
    chunks.push(String(value));
  });
  try {
    await action();
    return chunks.join("");
  } finally {
    stdout.mockRestore();
    log.mockRestore();
  }
}

const limitations: DependencyLimitation[] = [
  {
    code: "REPLACEMENT_NOT_APPLIED",
    source: "GO_MOD",
    message: "wire replacement detail",
    modulePaths: [
      "example.org/one",
      "example.org/two",
      "example.org/three",
      "example.org/four",
      "example.org/five",
    ],
    modulePathsTruncated: true,
  },
  {
    code: "EXCLUSION_NOT_APPLIED",
    source: "GO_MOD",
    message: "wire exclusion detail",
    modulePaths: ["example.org/blocked"],
    modulePathsTruncated: false,
  },
  {
    code: "INCOMPLETE_REQUIREMENTS",
    source: "GO_MOD",
    message: "wire requirement detail",
    modulePaths: [],
    modulePathsTruncated: false,
  },
];

it.each([tag, registry, undefined])(
  "shows Go dependency root and go.mod limitations for %j",
  async (releaseProvenance) => {
    const service = createMockPackageIntelligenceService({
      packageDependencies: async () => ({
        package: { name, version, registry: "GO" },
        releaseProvenance,
        limitations,
      }),
    });
    const mcp = createParityMcpTool("pkg_deps", {
      packageIntelligenceService: service,
    });
    const cli = (json: boolean) =>
      captureCli(() =>
        pkgDepsAction(
          target,
          { json },
          {
            packageIntelligenceService: service,
            codeNavigationUrl: "https://example.test",
            hasValidToken: true,
            mcpUrl: "https://mcp.example.test",
          },
        ),
      );
    for (const json of [false, true]) {
      const result = await mcp.handler(
        { target, format: json ? "json" : "text" },
        {},
      );
      expect(result.isError).not.toBe(true);
      for (const output of [await cli(json), result.content[0]?.text ?? ""]) {
        if (json) {
          const payload = JSON.parse(output);
          expect(payload.limitations).toEqual(limitations);
          expect(payload.releaseProvenance).toEqual(
            releaseProvenance === registry
              ? { kind: "REGISTRY" }
              : releaseProvenance,
          );
        } else {
          const text = output.replace(/\s+/g, " ");
          expect(
            text.includes(
              "Source: repository tag 1.31.4 at github:istio/istio@a079f649.",
            ),
          ).toBe(releaseProvenance === tag);
          expect(text).toContain(
            "go.mod replaces example.org/one, example.org/two, example.org/three, example.org/four, example.org/five and more. When this is the main module, Go builds the replacements instead; check them before relying on this list.",
          );
          expect(text).toContain(
            "go.mod excludes some versions of example.org/blocked. When this is the main module, Go cannot select them; check before pinning.",
          );
          expect(text).toContain(
            "Some go.mod requirements were malformed and skipped, so this dependency list may be incomplete.",
          );
          for (const { message } of limitations)
            expect(text).not.toContain(message!);
        }
      }
    }
  },
);

const changelogEntries: ChangelogEntryDetail[] = [
  { version, releaseProvenance: tag },
  {
    version: "1.31.3-rc.3",
    releaseProvenanceUnavailableReason: "TAG_UNAVAILABLE",
  },
  {
    version: "1.31.3-rc.2",
    releaseProvenanceUnavailableReason: "AMBIGUOUS_TAG",
  },
  {
    version: "1.31.3-rc.1",
    releaseProvenance: registry,
    projectTagUnavailableReason: "TAG_UNAVAILABLE",
  },
  {
    version: "1.31.3-beta.3",
    releaseProvenance: registry,
    projectTagUnavailableReason: "PUBLICATION_UNVERIFIED",
  },
  {
    version: "1.31.3-beta.2",
    releaseProvenance: registry,
    projectTagUnavailableReason: "DIFFERENT_CHECKOUT",
  },
  { version: "1.31.3-beta.1", releaseProvenance: registry },
  { version: "1.31.3-beta.0" },
];

it.each(["range", "upgrade", "detailed upgrade"] as const)(
  "shows per-release Go evidence in %s",
  async (placement) => {
    const range = `go:${name}@1.31.2..${version}`;
    const detailed = placement === "detailed upgrade";
    const review = structuredClone(defaultPackageUpgradeReviewResponse);
    const row = review.reviews[0]!;
    row.registry = "GO";
    row.name = name;
    row.currentVersion = "1.31.2";
    row.targetVersion = version;
    row.versionDelta = "PATCH";
    row.currentReleaseProvenance = registry;
    row.targetReleaseProvenance = tag;
    row.changelog.entries = detailed
      ? changelogEntries.slice(0, 3)
      : changelogEntries;
    row.changelog.sampledEntries = detailed ? changelogEntries.slice(3) : [];
    row.changelog.riskCoverage.versionsWithoutNotes = changelogEntries.length;
    row.changelog.statements = {
      totalCount: 0,
      matchingCount: 0,
      items: [],
      coverage: changelogEntries.map(({ version }) => ({
        version: version!,
        status: "WITHOUT_NOTES",
        statementsTotal: 0,
        statementsAssessed: 0,
        statementsNotAssessed: 0,
        statementsNoImpact: 0,
        statementsUnclassified: 0,
      })),
    };
    const service = createMockPackageIntelligenceService({
      packageChangelog: async () => ({ entries: changelogEntries }),
      packageUpgradeReview: async () => review,
    });
    const deps = {
      packageIntelligenceService: service,
      codeNavigationUrl: "https://example.test",
      hasValidToken: true,
      mcpUrl: "https://mcp.example.test",
    };
    const mcp = createParityMcpTool(
      placement === "range" ? "pkg_changelog" : "pkg_upgrade_review",
      deps,
    );
    const args =
      placement === "range"
        ? { target: range, omit_bodies: true }
        : {
            registry: "go",
            package_name: name,
            current_version: "1.31.2",
            target_version: version,
            verbose: detailed,
          };
    for (const json of [false, true]) {
      const cli = await captureCli(() =>
        placement === "range"
          ? pkgChangelogAction(range, { json, body: false }, deps)
          : pkgUpgradeReviewAction(range, { json, verbose: detailed }, deps),
      );
      const result = await mcp.handler(
        { ...args, format: json ? "json" : "text" },
        {},
      );
      expect(result.isError).not.toBe(true);
      for (const output of [cli, result.content[0]?.text ?? ""]) {
        if (json) {
          const payload = JSON.parse(output);
          const changelog = payload.reviews?.[0]?.changelog;
          const entries =
            placement === "range"
              ? payload.entries.items
              : [...changelog.entries, ...(changelog.sampledEntries ?? [])];
          expect(entries).toEqual(
            placement === "upgrade"
              ? [
                  { version, releaseProvenance: tag },
                  {
                    version: "1.31.3-rc.3",
                    releaseProvenanceUnavailableReason: "TAG_UNAVAILABLE",
                  },
                  {
                    version: "1.31.3-rc.2",
                    releaseProvenanceUnavailableReason: "AMBIGUOUS_TAG",
                  },
                  {
                    version: "1.31.3-rc.1",
                    projectTagUnavailableReason: "TAG_UNAVAILABLE",
                  },
                  {
                    version: "1.31.3-beta.3",
                    projectTagUnavailableReason: "PUBLICATION_UNVERIFIED",
                  },
                  {
                    version: "1.31.3-beta.2",
                    projectTagUnavailableReason: "DIFFERENT_CHECKOUT",
                  },
                ]
              : [
                  { version, releaseProvenance: tag },
                  {
                    version: "1.31.3-rc.3",
                    releaseProvenanceUnavailableReason: "TAG_UNAVAILABLE",
                  },
                  {
                    version: "1.31.3-rc.2",
                    releaseProvenanceUnavailableReason: "AMBIGUOUS_TAG",
                  },
                  {
                    version: "1.31.3-rc.1",
                    projectTagUnavailableReason: "TAG_UNAVAILABLE",
                  },
                  {
                    version: "1.31.3-beta.3",
                    projectTagUnavailableReason: "PUBLICATION_UNVERIFIED",
                  },
                  {
                    version: "1.31.3-beta.2",
                    projectTagUnavailableReason: "DIFFERENT_CHECKOUT",
                  },
                  { version: "1.31.3-beta.1" },
                  { version: "1.31.3-beta.0" },
                ],
          );
        } else {
          const text = output.replace(/\s+/g, " ");
          expect(text).toContain(
            `${version} | repository tag ${version} at a079f649`,
          );
          expect(text).toContain(
            "1.31.3-rc.3 | tag could not be verified (retry)",
          );
          expect(text).toContain(
            "1.31.3-rc.2 | ambiguous tag (1.31.3-rc.2 and v1.31.3-rc.2 both exist)",
          );
          expect(text).toContain(
            "1.31.3-rc.1 | project tag notes not used: tag could not be verified (retry)",
          );
          expect(text).toContain(
            "1.31.3-beta.3 | project tag notes not used: published module could not be matched to the tag",
          );
          expect(text).toContain(
            "1.31.3-beta.2 | project tag notes not used: tag and published module point to different repositories or commits",
          );
          expect(text).not.toMatch(/1\.31\.3-beta\.[01] \|/);
          const footer =
            "Releases marked repository tag have no published Go module version.";
          if (placement === "range") {
            expect(text.trimEnd().endsWith(footer)).toBe(true);
            expect(text.split(footer)).toHaveLength(2);
          } else {
            expect(text).not.toContain(footer);
          }
          expect(
            text.match(/Go publishes no module version/g) ?? [],
          ).toHaveLength(placement === "range" ? 0 : 1);
        }
      }
    }
  },
);

const cases = [
  ["info", "pkg_info", { target }, ["releaseProvenance"]],
  ["vulns", "pkg_vulns", { target }, ["releaseProvenance"]],
  ["batch", "pkg_vulns", { targets: [target, target] }, ["releaseProvenance"]],
  [
    "changelog",
    "pkg_changelog",
    { target, verbatim: true },
    ["releaseProvenance"],
  ],
  [
    "range",
    "pkg_changelog",
    { target: `go:${name}@1.31.3..${version}`, omit_bodies: true },
    ["releaseProvenance"],
  ],
  [
    "upgrade",
    "pkg_upgrade_review",
    {
      registry: "go",
      package_name: name,
      current_version: "1.31.3",
      target_version: version,
    },
    ["currentReleaseProvenance", "targetReleaseProvenance"],
  ],
] as const;

for (const [placement, tool, args, fields] of cases) {
  for (const verbose of placement === "upgrade" ? [false, true] : [false]) {
    it.each([tag, registry, null])(
      `renders ${placement} with verbose=${verbose} and provenance %j`,
      async (provenance) => {
        const service = fixtures(provenance);
        const deps = {
          packageIntelligenceService: service,
          codeNavigationUrl: "https://example.test",
          hasValidToken: true,
          mcpUrl: "https://mcp.example.test",
        };
        const mcp = createParityMcpTool(tool, {
          packageIntelligenceService: service,
        });
        const runCli = (json: boolean): Promise<string> =>
          captureCli(() => {
            const options = { json, verbose };
            switch (placement) {
              case "info":
                return pkgInfoAction(target, options, deps);
              case "vulns":
                return pkgVulnsAction(target, options, deps);
              case "batch":
                return pkgVulnsAction([target, target], options, deps);
              case "changelog":
                return pkgChangelogAction(
                  target,
                  { ...options, verbatim: true },
                  deps,
                );
              case "range":
                return pkgChangelogAction(
                  `go:${name}@1.31.3..${version}`,
                  { ...options, body: false },
                  deps,
                );
              case "upgrade":
                return pkgUpgradeReviewAction(
                  `go:${name}@1.31.3..${version}`,
                  options,
                  deps,
                );
            }
          });
        const cliText = await runCli(false);
        const mcpText = await mcp.handler(
          { ...args, verbose, format: "text" },
          {},
        );
        expect(mcpText.isError).not.toBe(true);
        const hasTag = provenance === tag && placement !== "range";
        for (const rendered of [cliText, mcpText.content[0]?.text ?? ""]) {
          const text = rendered.replace(/\s+/g, " ");
          if (
            placement === "info" ||
            placement === "vulns" ||
            placement === "batch"
          ) {
            if (provenance !== registry)
              expect(text).toContain(releaseGap.nextStep);
            if (provenance === null) expect(text).toContain(releaseGap.message);
            else expect(text).not.toContain(releaseGap.message);
          }
          if (!hasTag) {
            expect(text).not.toContain("Source: repository tag");
            expect(text).not.toContain("Go publishes no module version");
            continue;
          }
          expect(text).not.toContain("refs/tags/");
          if (placement === "upgrade") {
            expect(text).toContain(
              "Current: repository tag 1.31.3 at github:istio/istio@08b466bf Target: repository tag 1.31.4 at github:istio/istio@a079f649 Go publishes no module version for either release.",
            );
          } else {
            expect(rendered).toContain(
              "Source: repository tag 1.31.4 at github:istio/istio@a079f649.\nGo publishes no module version for this release.",
            );
          }
          expect(text.match(/Go publishes no module version/g)).toHaveLength(
            placement === "batch" ? 2 : 1,
          );
          if (placement === "batch") {
            expect(rendered).not.toContain(`go:${name}: `);
          }
        }
        const cliJson = JSON.parse(await runCli(true));
        const mcpJson = await mcp.handler(
          { ...args, verbose, format: "json" },
          {},
        );
        expect(mcpJson.isError).not.toBe(true);
        const remote = JSON.parse(mcpJson.content[0]?.text ?? "");
        expect(remote).toEqual(cliJson);
        const rows =
          placement === "info"
            ? [remote.results[0].info]
            : placement === "batch"
              ? remote.results
              : placement === "upgrade"
                ? remote.reviews
                : [remote];
        for (const row of rows) {
          for (const field of fields) {
            if (!provenance || placement === "range") {
              expect(row).not.toHaveProperty(field);
            } else if (provenance === registry) {
              expect(row[field]).toEqual({ kind: "REGISTRY" });
            } else if (field === "currentReleaseProvenance") {
              expect(row[field]).toEqual(currentTag);
            } else {
              expect(row[field]).toEqual(tag);
            }
          }
        }
      },
    );
  }
}

it.each([
  [
    "current",
    currentTag,
    registry,
    "Current: repository tag 1.31.3 at github:istio/istio@08b466bf",
    "Target: repository tag",
  ],
  [
    "target",
    registry,
    tag,
    "Target: repository tag 1.31.4 at github:istio/istio@a079f649",
    "Current: repository tag",
  ],
] as const)(
  "names the %s release when only one upgrade side came from a tag",
  async (side, current, target, source, absentSource) => {
    const mcp = createParityMcpTool("pkg_upgrade_review", {
      packageIntelligenceService: fixtures(target, current),
    });
    const result = await mcp.handler(
      {
        registry: "go",
        package_name: name,
        current_version: "1.31.3",
        target_version: version,
        format: "text",
      },
      {},
    );
    expect(result.isError).not.toBe(true);
    const text = result.content[0]?.text ?? "";
    expect(text).toContain(
      `${source}\n  Go publishes no module version for the ${side} release.`,
    );
    expect(text).not.toContain(absentSource);
  },
);
