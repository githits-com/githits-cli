import { expect, it, spyOn } from "bun:test";
import type { PackageReleaseProvenance } from "@githits/core-internal";
import { pkgChangelogAction } from "../commands/pkg/changelog.js";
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
