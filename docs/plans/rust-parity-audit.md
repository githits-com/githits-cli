# Rust parity audit, 2026-12-30

The [conversion plan](rust-conversion.md) tracks fixes and release gates.
This audit compares the built TypeScript CLI and its local MCP server with the
Rust release executable. Both were built from main at `1f94c26` on macOS arm64
and ran against the production services with default settings. It replaces the
audit of the development services from earlier the same day.

**Result.** The two clients agree in production. Text matches in nearly every
case, package reports included, and the public API fields that native reads are
deployed. The remaining differences are [accepted](#accepted-changes), except
five open [public API gaps](#public-api-gaps). The audit found one
[native defect](#native-defects), in reports with source details, and it is
fixed after the audited revision.

## What was measured

Both hosts ran with an existing file-stored login, redirected streams, no
color, and update and skill checks disabled. Each comparison used identical
inputs on one surface, and all cases ran one at a time. CLI calls started a new
process. MCP calls reused stdio sessions.

| Set | Surface | Paired cases | Both succeeded | Same JSON | Same text |
| --- | --- | ---: | ---: | ---: | ---: |
| Navigation and search | CLI | 20 | 17 | 17 | 18 |
| Navigation and search | Local MCP | 20 | 17 | 17 | 20 |
| Repository diffs | CLI | 10 | 8 | 10 | 10 |
| Repository diffs | Local MCP | 10 | 8 | 10 | 10 |
| Dependencies and changelogs | CLI | 8 | 6 | 7 | 7 |
| Dependencies and changelogs | Local MCP | 8 | 6 | 7 | 7 |
| Package info | CLI | 10 | 10 | 0 | 10 |
| Package info | Local MCP | 10 | 10 | 0 | 10 |
| Upgrade reviews | CLI | 17 | 17 | 5 | 13 |
| Upgrade reviews | Local MCP | 18 | 18 | 6 | 15 |
| Vulnerability reports | CLI | 28 | 28 | 14 | 27 |
| Vulnerability reports | Local MCP | 28 | 28 | 14 | 27 |
| Vulnerability reports with details | CLI | 2 | 2 | 0 | 1 |
| Vulnerability reports with details | Local MCP | 2 | 2 | 0 | 1 |
| Advisory lookup | CLI | 2 | 0 | 2 | 2 |

Each case contributes one comparison per format. The last two columns include
matching errors. The comparison covers exit status and both output channels,
or MCP `isError` and returned text. It ignores outer whitespace and JSON key
order. Extra fields, wrapped lines and rounding count as differences. Most JSON
differences are the accepted additions and cuts below.

The table counts first attempts. In two CLI cases the data changed between the
two calls: verbose Next.js text and compact `vcpkg:openexr` package info JSON.
Both matched on repeat, apart from accepted differences.

### Reproducing the comparisons

```sh
unset GITHITS_ENV
bun run build
cargo build --locked --workspace --release
node dist/cli.js pkg vulns pypi:opencv-python@5.1.0.95
target/release/githits pkg vulns pypi:opencv-python@5.1.0.95
bun run smoke:cli --case pkg_vulns --mode unauthenticated --cli-bin target/release/githits --compare-cli-entry dist/cli.js
```

`--compare-cli-entry` requires `--case`. For local MCP, start each executable
with `mcp start` and call the matching tool. `GITHITS_DEBUG=http-request`
prints the duration and decoded response bytes of each request.

## Live cases and findings

Unless specified, each row covers CLI and MCP in text and JSON. `express`
means `npm:express@5.2.1`, `missing` means `npm:express@9999.0.0`, and
`lodash` means `npm:lodash@4.17.20`.

| Tool | Cases | Observed result |
| --- | --- | --- |
| `pkg_info` | express compact and verbose, verbose batch [express, `cargo:serde@1.0.228`, express], `packagist:monolog/monolog@v3.8.1`, `pypi:opencv-python@5.1.0.95`, `pypi:memray@1.15.0` and `vcpkg:openexr@3.4.4` compact and verbose | Same text. JSON adds `licenseInfo.explanation`. |
| `pkg_deps` | express default and issues, same Packagist tag | Express matched. TypeScript rejects the `v` tag and Rust resolves 3.8.1. |
| `pkg_changelog` | `npm:express@4.20.0`, verbose `4.19.2..4.20.0`, express with limit 1 compact and verbose, limit on a single release | All matched. |
| `pkg_upgrade_review` | Express 5.0.0 to 5.2.1 and 4.21.2 to 5 compact and verbose, Express 5.0.0 to an unpublished version, batch with Lodash, MCP single-item batch, and a batch with `npm:nonexistent-pkg-zzz-123@1.0.0..2.0.0` compact and verbose | Compact text and JSON matched. Verbose JSON lacks `changelog.sampledEntries`. Verbose text matched except for the batch, where native wraps the totals and leaves out the hint to use verbose. |
| `pkg_upgrade_review` advisories | Verbose text for Next.js 13.0.0 to 14.2.0, memray 1.15.0 to 1.21.1, cryptography 42.0.0 to 43.0.1, Lodash 4.17.20 to 4.17.21, axios 0.21.0 to 1.6.0, Pillow 9.0.0 to 10.2.0 and log4j-core 2.14.0 to 2.17.1 | All text matched, apart from blank lines inside quoted notes in axios: TypeScript leaves two trailing spaces there. Verbose JSON lacks `assessmentStatus` and, in Next.js, `assessmentReasons` on comparison rows. |
| `pkg_vulns` | lodash compact, verbose and details; batch [lodash, express]; express and `vcpkg:openexr@3.4.4` compact and verbose, alone and as a batch; `npm:express@4.17.1` with scope all and medium severity, and with transitive checks; `pypi:opencv-python@5.1.0.95` and `pypi:cryptography@42.0.0` compact and verbose; batch [memray, cryptography, `npm:express@4.17.1`, lodash] compact and verbose | Same text. JSON differs by the accepted additions and cuts, and by the dependency ranges in the [gap table](#public-api-gaps). |
| `pkg_vulns` | `npm:@bufbuild/buf-linux-x64@1.49.0` compact and verbose | Same, except that verbose native text also names the advisory that an upgrade adds. TypeScript gives only the count. |
| `pkg_vulns` | `pypi:memray@1.15.0` compact, verbose and details | Compact and verbose text matched, and JSON differs by the accepted additions and cuts. In details TypeScript now gets a source report for all 162 bundled and 2 package advisories. For 64 of them it prints the CVE List report and native printed [the OSV one](#native-defects). TypeScript details text also omits the possibly affected components. |
| `pkg_vulns` | `pypi:pyproj@3.8.0`, `pypi:rasterio@1.5.2` and `pypi:onnxruntime@1.32.0` verbose | Same text, with the backend's reason for each platform that has no confirmed upgrade. JSON differs by the accepted additions and cuts. |
| `pkg_vulns` disputed scope | lodash compact and verbose, opencv compact | Same text and findings. |
| `vulns` (CLI only) | `GHSA-3ppc-4f35-3m26 CVE-2026-26996 CVE-2099-9999999` compact and verbose | All matched, including the unknown ID. |
| `resolve_target` | `express` compact and verbose | Same text. One JSON score differs by rounding (0.92). |
| `read` | express `package.json` lines 1-5, `createApplication`, `lib/application.js` default span and lines 151-300, `site:expressjs.com` `en/resources`, missing | All matched except the CLI line wrapping of the missing-version error. |
| `list` | express file, root and cursor replay, `site:expressjs.com`, missing | Pages and replay matched. The missing version has `details.apiCode` in Rust and `details.graphqlCode` in TypeScript. CLI wrapping differs. |
| `grep`, `search`, `search_status` | Match, cursor replay and missing version; offsets 0 and 2 and missing version; unknown reference | All matched. |
| `code_diff` | Express 4.18.1 to 4.18.2 inventory and patch, and eight kernel.org, Googlesource and Launchpad cases: `HEAD..HEAD` on each host, git `v2.40.0..v2.40.1`, Android core `android-13.0.0_r1..android-14.0.0_r1` and `android-14.0.0_r1..android-14.0.0_r2`, and Launchpad `HEAD~1..HEAD` and `production..HEAD` | All matched, including both Launchpad errors. |

## Native defects

**Details showed a source report that the finding does not cite.** With
`--details`, native printed the OSV record of every advisory. In memray 64
advisories rest on the CVE List alone, and their OSV record can disagree with
the finding. CVE-2025-9230 was listed as critical 9.8 above a source vector
without confidentiality or integrity impact. The difference became visible when
the backend began to send CVE List reports to TypeScript.
[#1005](https://github.com/githits-com/githits-cli/pull/1005) picks the report
by the publications of the finding. With it native prints the same text, links,
dates and severity as TypeScript for all 64, except for the
[missing fields](#public-api-gaps).

## Backend issues

No request failed for a reason other than the tested input. One known issue
needs no client change: a request can fail while the service restarts, because
the proxy in front of the backend cuts connections 20 seconds after a server is
told to stop. The error is marked retryable. The issue did not occur in this
audit.

## Public API gaps

Native reads the rows marked **Adopted**, and all of them work in production.
GraphQL names are the fields the TypeScript client selects.

| User-visible loss | GraphQL field | Public API field | State |
| --- | --- | --- | --- |
| Whether a fix version is an upgrade, a prerelease and published | `upgradePathDetails` | `upgrade_path_details` beside `upgrade_paths`, single and batch | Adopted |
| Grouped undecided checks. Native compact opencv has 186 lines against 72. | `componentCoverage` | `component_coverage` on `VulnerabilityEvidence`, `BatchVulnerabilityAssessment` and `PackageInfoSecurity` | Adopted |
| Component coverage of each upgrade candidate and platform, in single and batch reports. Verbose text and JSON need it, compact text does not. | `componentCoverage` and `coverageGaps` on `bundledUpgradeGuidance.candidates` and its `profiles` | `component_coverage` on `VulnerabilityUpgradeCandidate`, the batch candidate and their `profiles`, with the profiles' `coverage_gaps` | Adopted |
| Component and progress of each check, and the scheduled retry wording | `coverageGaps` fields `component`, `componentVersion`, `platform`, `progress`, `advisoryIds`, `undecidedAdvisoryIds` and `divergedFixBoundary` | The same fields in snake case on `PackageInfoCoverageGap` | Adopted |
| Undecided advisories that no component row covers | `undecidedOutsideComponentsCount` | `undecided_outside_components_count` on the single report and `PackageInfoSecurity`. The backend has no batch value and the TypeScript batch does not read one. | Adopted |
| Severity and bundled uncertainty in `pkg info` | `affectedSeveritySummary`, `affectedMalwareCount`, `undecidedBundledAdvisoryCount`, `versionMatchedBundledAdvisoryCount` and `versionMatchedBundledSeveritySummary` | `affected_severity`, `affected_malware_count`, `undecided_bundled_advisory_count`, `version_matched_bundled_advisory_count` and `version_matched_bundled_severity` on `PackageInfoSecurity` | Adopted |
| Whether GitHub data is current | `github.availability`, `availabilityCheckedAt` and `observedAt` | The same fields in snake case on `PackageInfoGithubRepository` | Adopted |
| Component version, platform and advisory IDs in batch reports | Batch `bundledAdvisoryGroups` and candidate `components` | `platform_groups` on `BatchVulnerabilityBundled`; `package_check` on the batch candidate; candidate versions and advisory outcome IDs on the batch component comparison | Adopted |
| Where a bundled library came from and which distribution fixes were checked | `distributionOrigins`, `memberCount` and `uncheckedVendorPatchMemberCount` | `distribution_origins` on bundled groups, component rows and coverage gaps; `member_count` and `unchecked_vendor_patch_member_count` on component rows | Adopted |
| References that support a source's record | `supportingReferences` | `supporting_references` on original checks and bundled matches | Adopted |
| Which upgrade fixes what on each platform. | `bundledUpgradeGuidance.candidates.profiles` and `bundledAdvisoryGroups.replacementCheck` | `profiles` on `VulnerabilityUpgradeCandidate` and the batch candidate, and `replacement_check` on bundled groups | Adopted |
| Why sources disagree, and the `disputed` scope | `analysis`, `nonAffectingDisagreementCount` and the `disputedOnly` argument | `analysis` on advisories and batch findings, `non_affecting_disagreement_count`, and a `disputed_only=true` query parameter used with `advisory_scope=non_affecting`. The scope enum is closed in v1 and gains no value. | Adopted |
| Upstream advisories for a vcpkg port | `upstreamAdvisories` | `upstream_advisories` on `VulnerabilityEvidence` and `BatchVulnerabilityAssessment` | Adopted |
| Examples of non-affecting advisories in a clean verbose report | `nonAffectingExamples` and `latestAdvisoryModifiedAt` | `non_affecting_examples` on `VulnerabilityEvidence`, with `latest_advisory_modified_at` | Adopted |
| Matching file, source and verified fix for each bundled advisory | `evidence.bundledArtifact` | Per-advisory matches on `VulnerabilityBundled`, embedded through the bundled details selector | Adopted |
| Bundled files that led to excluding an advisory. TypeScript verbose text lists them as evidence of a disputed opencv finding. Native gives the verdict and the reason. | `evidence.bundledArtifact` on non-affecting findings | None. Bundled matches cover affecting findings only. | Not decided |
| Related advisories and matched version ranges in batch text | `relatedAdvisories` and the ranges of each batch finding | `related` and `advisories` on `BatchVulnerabilityAssessment` | Adopted |
| Title of each bundled advisory in verbose batches | Batch `bundledAdvisoryGroups` advisory titles | `summary` on `advisories` of `BatchVulnerabilityAssessment`, unless `include_bundled_only_findings` is false | Adopted |
| Whether each upgrade review advisory was fully assessed | `assessmentStatus` and `assessmentReasons` | The same fields in snake case on the current and target advisories of an upgrade review | Adopted |
| All affected version ranges of a vulnerable dependency in `--transitive` JSON. Native gives only the ranges that match the resolved version. Text is the same. | `affectedRanges` on transitive occurrences | None. Dependency findings have `matched_affected_version_ranges`. | Not decided |
| Fewer details reports per day. Source reports are read one ID per request, so native memray details costs 166 to 168 units against 56. See [timings](#timings). | `sourceDetails` on each page of advisories | None. `GET /v1/vulnerabilities/{id}` takes one ID. | Not decided |
| `example --explain` | `includeExplanation` on the REST request | An explanation option on `ExampleRequest`. Native returns `UNSUPPORTED_OPTION` before generation. | Not decided |
| Credits, schema version and content normalization of a CVE List report in `--details`, and its references beyond the first 20. Native JSON says that they are missing, and text says it of the credits. In memray 55 of 64 such reports have credits, and 6 of the 63 bundled ones have more references. | `sourceDetails` on each advisory | `advisory_result` of `GET /v1/vulnerabilities/{id}` has neither credits nor a schema version, and marks a cut reference list. | Not decided |

## Accepted changes

- Planned retirements: `docs`, `code files`, `code read` and `code grep`.
  Native routing, certificate stores and proxy handling are documented
  [migration differences](../implementation/config.md#native-proxy-settings).
- Verbose upgrade review JSON leaves `assessmentStatus` off comparison rows
  (`added`, `fixed`, `unchanged` and the others). TypeScript passes on the
  backend's `NOT_ASSESSED` there, which only says that a comparison of two
  releases has no assessment of its own. The rows of the current and target
  release have one in both clients. The same goes for `assessmentReasons`: the
  comparison rows repeat the reason of the current and target rows.
- Useful native additions: `licenseInfo.explanation`, evidence `advisoryUrl`,
  `sourcePublisher` and `sourceContentChanged`, `matchedSymbolCount`, sample
  advisory IDs, counts and `divergedFixBoundary` in coverage gaps, and
  transitive severity buckets, affected package count, publications and
  truncation flag.
- Verbose text names the advisories that an upgrade adds, and wraps the totals
  of a batch review. Details text says "Affects bundled components" where
  TypeScript says "Affects a bundled component". Native also leaves no trailing
  spaces on blank lines inside quoted release notes.
- Score rounding within the smoke tolerance, native wrapping of CLI errors to
  the terminal width, and the signed 32-bit `search.offset` maximum.
- `details.apiCode` in place of `details.graphqlCode`, because native calls a
  different API. Record it in the migration guidance.
- `pkg deps` accepts a Packagist `v` tag in Rust. The rule for TypeScript is
  [still open](open-backlog.md#packagist-v-prefixed-versions).

### Accepted verbose data cuts

The switch to Rust is the cut-off for verbose data that no reader needs. Native
omits the following from full JSON or verbose output. These omissions are
accepted. List them in the cutover release notes.

| Omitted data | Reason |
| --- | --- |
| Linked symbol names in bundled matches | Internal matching detail. The file, source and verdict carry the evidence. |
| Bundled matches repeated under each package advisory in `evidence` | `bundledAdvisoryGroups` has the same matches. All eight per advisory were there for cryptography 42.0.0. |
| Path and SHA-512 of a replacement artifact | The version identifies it. |
| `contentDigest` and `assessedContentDigest` | Copied source fingerprints. Native keeps `sourceContentChanged`, which states the consequence. |
| `affectedEntryIndices` and `sourceModifiedNs` | Internal positions and nanosecond timestamps. |
| Related advisory `assessmentComplete` | The public API does not send it. Each of the advisory's evidence rows keeps its own `complete`. Found in verbose JSON for `vcpkg:openexr@3.4.4`, which therefore does not match exactly. |
| Finding `relationship` | Always `PACKAGE` for these rows. Related advisories have their own list. |
| Transitive `calculatedAt`, per-package `nonAffectingCount`, and `publishedAt` and `modifiedAt` on each row | JSON only. The approved public API design leaves them out. |
| `changelog.sampledEntries` | Repeated all four entries of `changelog.entries` in the Express 5.0.0 to 5.2.1 report. |

Archive reader revisions belong to the same group but did not occur in these
cases.

## Timings

The cases ran one at a time from one machine, with no other request from this
audit running. Compact values, both `pkg info` rows and the compact upgrade
reviews are medians of three runs. Other values are single runs. Response size
is decoded bytes over all requests, with the number of requests in parentheses.
Values are TypeScript / native in seconds, for the production service.

| Case | CLI text | CLI JSON | MCP text | MCP JSON | Response KB, text | Response KB, JSON |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| memray | 3.4 / 3.7 | 3.4 / 3.4 | 2.9 / 3.2 | 3.0 / 3.4 | 66 (1) / 92 (1) | 83 (1) / 97 (1) |
| memray verbose | 16.1 / 17.0 | 18.9 / 16.6 | 15.4 / 16.1 | 17.0 / 14.6 | 730 (6) / 363 (5) | 792 (6) / 470 (7) |
| memray details | 163.1 / 20.7 | 158.7 / 27.8 | 171.2 / 19.6 | 144.5 / 29.1 | 611 (56) / 3337 (167) | 1198 (56) / 3621 (171) |
| memray details, native with the fix | 22.7 | 21.9 | 20.9 | 21.2 | 3373 (166) | 3565 (168) |
| opencv-python | 5.1 / 4.0 | 4.1 / 4.3 | 4.1 / 4.2 | 3.9 / 4.0 | 60 (1) / 55 (1) | 76 (1) / 82 (1) |
| opencv-python verbose | 22.1 / 19.4 | 21.7 / 21.9 | 23.1 / 19.5 | 25.3 / 22.7 | 1406 (6) / 360 (5) | 1413 (6) / 449 (7) |
| cryptography | 2.2 / 2.1 | 2.5 / 2.2 | 2.0 / 2.2 | 2.0 / 2.2 | 48 (1) / 105 (1) | 78 (1) / 113 (1) |
| cryptography verbose | 9.2 / 3.0 | 10.1 / 5.2 | 11.8 / 4.1 | 12.0 / 6.1 | 376 (8) / 351 (1) | 527 (8) / 406 (2) |
| pyproj verbose | 7.5 / 5.0 | 6.4 / 5.4 | 6.9 / 5.7 | 6.9 / 5.6 | 806 (4) / 256 (3) | 807 (4) / 308 (4) |
| rasterio verbose | 10.1 / 8.0 | 9.9 / 9.9 | 10.5 / 9.0 | 9.6 / 9.2 | 879 (6) / 309 (5) | 878 (6) / 392 (7) |
| onnxruntime verbose | 1.9 / 1.4 | 1.8 / 1.4 | 1.5 / 1.5 | 1.5 / 1.7 | 476 (3) / 98 (2) | 476 (3) / 126 (3) |
| vulns batch | 4.7 / 4.2 | 4.6 / 4.4 | 3.3 / 3.6 | 4.1 / 3.6 | 122 (1) / 189 (1) | 139 (1) / 198 (1) |
| vulns batch verbose | 7.6 / 7.8 | 4.2 / 4.4 | 7.7 / 8.8 | 4.8 / 5.4 | 351 (2) / 554 (2) | 459 (1) / 547 (1) |
| pkg info opencv | 3.2 / 2.9 | 3.1 / 2.6 | 2.7 / 2.6 | 2.9 / 3.2 | 18 (1) / 20 (1) | 16 (1) / 22 (1) |
| pkg info opencv verbose | 2.8 / 2.6 | 3.3 / 2.7 | 2.6 / 3.2 | 2.7 / 3.3 | 20 (1) / 22 (1) | 16 (1) / 22 (1) |
| Express 4 to 5 | 1.0 / 0.8 | 1.0 / 0.7 | 0.6 / 0.8 | 0.6 / 0.7 | 17 (1) / 31 (1) | 17 (1) / 31 (1) |
| Express 4 to 5 verbose | 1.0 / 0.8 | 1.0 / 0.8 | 0.6 / 0.8 | 0.6 / 0.8 | 35 (1) / 43 (1) | 55 (1) / 53 (1) |
| Upgrade batch, one missing | 1.1 / 0.7 | 1.1 / 0.7 | 0.5 / 0.7 | 0.6 / 0.7 | 5 (1) / 11 (1) | 5 (1) / 11 (1) |
| Upgrade batch verbose | 1.1 / 0.7 | 1.1 / 1.0 | 0.9 / 1.0 | 0.9 / 0.9 | 36 (1) / 44 (1) | 56 (1) / 54 (1) |

On the CLI native takes about as long as TypeScript or less. The largest gap is
0.9 seconds, in verbose memray text. Over MCP, where process start does not
count, small native requests take 0.1 to 0.6 seconds longer, and the largest gap
is 1.1 seconds in the verbose vulnerability batch. Compact upgrade reviews,
vulnerability batches and cryptography reports transfer up to about twice the
TypeScript bytes on native.

Details reports read the source report of every advisory once. Native is still
five to nine times as fast there, with more requests and bytes. The row
with the fix also has the larger pages of bundled findings from
[#1004](https://github.com/githits-com/githits-cli/pull/1004). Every source report also
carries affected versions, ranges and package groups that native does not print,
and the public API has no option to leave them out.

Two native memray details reports in one minute use 332 to 336 of the 360
requests that a user has per minute, so little else fits beside them. One report
costs 166 to 168 units against 56 on TypeScript. An ordinary account has 1,000
units per UTC day, so 5 such reports fit natively against 17. The daily
allowance is from the backend code, not measured. This audit sent about 2,500
requests without reaching a limit.

## Local checks

- Every paired `--case` run passed in unauthenticated mode: auth, package,
  code and example cases. The only reported known difference was the
  `search.offset` maximum. Tool names, descriptors, the guide and server
  instructions matched otherwise.
- The full unauthenticated CLI suite and MCP registration passed for the
  native executable and for the built TypeScript CLI. The Windows
  `resolve --help` failure does not occur on macOS.
- The example case ran against the loopback fixture. No paid operation ran.

## Limits

This audit covers one platform. It did not run the setup comparison scripts,
the Rust workspace tests, Settings and Doctor comparisons, or a real keychain
sign-in. It also did not exercise signed upgrades, the hosted MCP deployment,
live paid requests, every registry, all pagination races or
every optional field. Other work ran on the machine during the timings, so
treat small differences as noise. Live results change with the data. Repeat
the [candidate checks](rust-conversion.md#candidate-acceptance) on the release
revision.
