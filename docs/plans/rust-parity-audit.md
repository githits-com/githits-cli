# Rust parity audit, 2026-12-30

The [conversion plan](rust-conversion.md) tracks fixes and release gates.
This audit compares the built TypeScript CLI and its local MCP server with the
Rust release executable. Both were built from main at `f0b065a2` on macOS arm64
(the verbose and details cases for memray at `d8b52a79`, after a backend fix)
and ran against the development services, which have the public API fields that
production still lacks. It replaces the 2026-12-29 audit of 0.50.0 against
production.

**Result.** Text matches in nearly every case, package reports included. The
remaining differences are [accepted](#accepted-changes), except four open
[public API gaps](#public-api-gaps). The audit also found two
[native defects](#native-defects), both fixed since, and
[backend issues](#backend-issues) that need no client change.
Repeat the audit against production once the public API is deployed there.

## What was measured

Both hosts ran with an existing file-stored login, redirected streams, no
color, and update and skill checks disabled. Each comparison used identical
inputs on one surface. CLI calls started a new process. MCP calls reused stdio
sessions.

| Set | Surface | Paired cases | Both succeeded | Same JSON | Same text |
| --- | --- | ---: | ---: | ---: | ---: |
| All tools | CLI | 56 | 47 | 43 | 52 |
| All tools | Local MCP | 55 | 48 | 42 | 53 |
| Large package reports | CLI | 16 | 16 | 7 | 15 |
| Large package reports | Local MCP | 16 | 16 | 7 | 15 |
| Added cases | CLI | 14 | 14 | 5 | 13 |
| Added cases | Local MCP | 14 | 14 | 5 | 13 |

Each case contributes one comparison per format. The last two columns include
matching errors. The comparison covers exit status and both output channels,
or MCP `isError` and returned text. It ignores outer whitespace and JSON key
order. Extra fields, wrapped lines and rounding count as differences. Most JSON
differences are the accepted additions and cuts below.

The added cases are `vcpkg:openexr@3.4.4` alone and in a batch with express,
express without findings, memray details, `pkg info` for memray and openexr, the
disputed scope for opencv, and an upgrade review to an unpublished version.

### Reproducing the comparisons

```sh
export GITHITS_ENV=dev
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
| `pkg_upgrade_review` advisories | Verbose text for Next.js 13.0.0 to 14.2.0, memray 1.15.0 to 1.21.1, cryptography 42.0.0 to 43.0.1, Lodash 4.17.20 to 4.17.21, axios 0.21.0 to 1.6.0, Pillow 9.0.0 to 10.2.0 and log4j-core 2.14.0 to 2.17.1 | The Security sections matched, except that native omitted the open reason of one Next.js advisory. That is [fixed](#native-defects), and the sections now match. |
| `pkg_vulns` | lodash compact, verbose and details; batch [lodash, express]; express and `vcpkg:openexr@3.4.4` compact and verbose, alone and as a batch; `npm:express@4.17.1` with scope all and medium severity, and with transitive checks; `pypi:opencv-python@5.1.0.95` and `pypi:cryptography@42.0.0` compact and verbose; batch [memray, cryptography, `npm:express@4.17.1`, lodash] compact and verbose | Same text. JSON differs by the accepted additions and cuts, and by the dependency ranges in the [gap table](#public-api-gaps). |
| `pkg_vulns` | `npm:@bufbuild/buf-linux-x64@1.49.0` compact and verbose | Same, except that verbose native text also names the advisory that an upgrade adds. TypeScript gives only the count. |
| `pkg_vulns` | `pypi:memray@1.15.0` compact, verbose and details | Compact and verbose text matched, and JSON differs by the accepted additions and cuts. In details TypeScript gets [no source report](#backend-issues) for 63 of the 162 bundled advisories and one of the package. Its details text also omits the possibly affected components. |
| `pkg_vulns` disputed scope | lodash compact and verbose, opencv compact | Same text and findings. |
| `vulns` (CLI only) | `GHSA-3ppc-4f35-3m26 CVE-2026-26996 CVE-2099-9999999` compact and verbose | All matched, including the unknown ID. |
| `resolve_target` | `express` compact and verbose | Same text. One JSON score differs by rounding (0.92). |
| `read` | express `package.json` lines 1-5, `createApplication`, `lib/application.js` default span and lines 151-300, `site:expressjs.com` `en/resources`, missing | All matched except the CLI line wrapping of the missing-version error. |
| `list` | express file, root and cursor replay, `site:expressjs.com`, missing | Pages and replay matched. The missing version has `details.apiCode` in Rust and `details.graphqlCode` in TypeScript. CLI wrapping differs. |
| `grep`, `search`, `search_status` | Match, cursor replay and missing version; offsets 0 and 2 and missing version; unknown reference | All matched. |
| `code_diff` | Express 4.18.1 to 4.18.2 inventory and patch, and eight kernel.org, Googlesource and Launchpad cases from the previous audit | All matched, including both Launchpad errors. |

## Native defects

Both are fixed on main, after the revision that this audit measured.

- **Verbose and details JSON read too many pages.** Native asked for the source
  checks of every bundled advisory and did not print them, which cut the page
  size from 100 to 23. Verbose opencv JSON took 42 seconds against 25 on
  TypeScript, and takes 25 with the fix.
- **Upgrade reviews did not say why an advisory result is open.** Verbose
  TypeScript text printed "Advisory range could not be evaluated" for
  GHSA-g77x-44xx-532m in Next.js. Native did not.

## Backend issues

These need no client change.

- **Source reports are missing in TypeScript details.** `--details` gets a null
  source for advisories whose main record is from the CVE List. This affects
  released clients too. A fix is in progress.
- **A request can fail while the service restarts.** One opencv request got a
  502. The proxy in front of the backend cuts connections 20 seconds after a
  server is told to stop, although the server itself finished the request. The
  error is marked retryable. A longer wait before the cut is prepared.

## Public API gaps

Native reads the rows marked **Adopted**. They work on the development service
and reach production with the next public API deployment. GraphQL names are the
fields the TypeScript client selects.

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
| Bundled files that led to excluding an advisory. TypeScript verbose text lists them as evidence of a disputed opencv finding. Native gives the verdict and the reason. | `evidence.bundledArtifact` on non-affecting findings | None. Bundled matches cover affecting findings only. | Not planned yet |
| Related advisories and matched version ranges in batch text | `relatedAdvisories` and the ranges of each batch finding | `related` and `advisories` on `BatchVulnerabilityAssessment` | Adopted |
| Title of each bundled advisory in verbose batches | Batch `bundledAdvisoryGroups` advisory titles | `summary` on `advisories` of `BatchVulnerabilityAssessment`, unless `include_bundled_only_findings` is false | Adopted |
| Whether each upgrade review advisory was fully assessed | `assessmentStatus` and `assessmentReasons` | The same fields in snake case on the current and target advisories of an upgrade review | Adopted |
| All affected version ranges of a vulnerable dependency in `--transitive` JSON. Native gives only the ranges that match the resolved version. Text is the same. | `affectedRanges` on transitive occurrences | None. Dependency findings have `matched_affected_version_ranges`. | Not decided |
| Fewer details reports per day. Source reports are read one ID per request, so native memray details costs 167 to 171 units against 56. See [timings](#timings). | `sourceDetails` on each page of advisories | None. `GET /v1/vulnerabilities/{id}` takes one ID. | Not decided |
| `example --explain` | `includeExplanation` on the REST request | An explanation option on `ExampleRequest`. Native returns `UNSUPPORTED_OPTION` before generation. | Not planned yet |

## Accepted changes

- Planned retirements: `docs`, `code files`, `code read` and `code grep`.
  Native routing, certificate stores and proxy handling are documented
  [migration differences](../implementation/config.md#native-proxy-settings).
- Verbose upgrade review JSON leaves `assessmentStatus` off comparison rows
  (`added`, `fixed`, `unchanged` and the others). TypeScript passes on the
  backend's `NOT_ASSESSED` there, which only says that a comparison of two
  releases has no assessment of its own. The rows of the current and target
  release have one in both clients.
- Useful native additions: `licenseInfo.explanation`, evidence `advisoryUrl`,
  `sourcePublisher` and `sourceContentChanged`, `matchedSymbolCount`, sample
  advisory IDs, counts and `divergedFixBoundary` in coverage gaps, and
  transitive severity buckets, affected package count, publications and
  truncation flag.
- Verbose text names the advisories that an upgrade adds, and wraps the totals
  of a batch review. Details text says "Affects bundled components" where
  TypeScript says "Affects a bundled component".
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

The report cases ran one at a time from one machine, with no other request from
this audit running. Compact values are medians of three runs, verbose and
details values are single runs. Response size is decoded bytes over all requests,
with the number of requests in parentheses. Values are TypeScript / native in
seconds. They are for the development service, so do not compare them with
earlier production figures.

| Case | CLI text | CLI JSON | MCP text | MCP JSON | Response KB, text | Response KB, JSON |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| memray | 3.5 / 3.3 | 3.7 / 3.4 | 3.4 / 3.3 | 3.6 / 3.5 | 64 (1) / 90 (1) | 81 (1) / 95 (1) |
| memray verbose | 19.0 / 16.0 | 20.1 / 17.9 | 18.4 / 17.8 | 18.5 / 15.9 | 713 (6) / 355 (5) | 773 (6) / 459 (7) |
| memray details | 177.6 / 21.6 | 177.9 / 29.1 | 176.1 / 24.9 | 182.0 / 27.6 | 420 (56) / 3252 (167) | 994 (56) / 3529 (171) |
| opencv-python | 5.2 / 4.2 | 4.4 / 4.1 | 4.5 / 4.7 | 4.9 / 4.3 | 58 (1) / 54 (1) | 74 (1) / 80 (1) |
| opencv-python verbose | 22.0 / 19.9 | 25.2 / 42.1 | 26.8 / 21.4 | 27.0 / 36.9 | 1373 (6) / 352 (5) | 1380 (6) / 471 (13) |
| opencv-python verbose, with the fix | | 23.2 / 24.5 | | 24.1 / 20.0 | | 1380 (6) / 438 (7) |
| cryptography | 2.4 / 2.3 | 2.5 / 2.2 | 2.2 / 2.0 | 2.1 / 2.1 | 45 (1) / 98 (1) | 73 (1) / 105 (1) |
| cryptography verbose | 10.7 / 3.5 | 10.3 / 5.1 | 9.9 / 3.4 | 9.6 / 6.7 | 360 (8) / 324 (1) | 500 (8) / 392 (2) |
| vulns batch | 5.5 / 4.4 | 4.5 / 4.3 | 4.2 / 3.9 | 4.3 / 4.4 | 118 (1) / 180 (1) | 132 (1) / 188 (1) |
| vulns batch verbose | 8.7 / 7.6 | 4.7 / 4.4 | 7.3 / 7.3 | 4.7 / 4.2 | 324 (2) / 487 (2) | 434 (1) / 515 (1) |
| pkg info opencv | 3.7 / 3.0 | 3.3 / 3.2 | 3.1 / 2.8 | 2.8 / 2.9 | 18 (1) / 20 (1) | 16 (1) / 21 (1) |
| pkg info opencv verbose | 3.3 / 3.0 | 3.9 / 3.7 | 3.5 / 2.9 | 2.9 / 2.9 | 20 (1) / 21 (1) | 16 (1) / 21 (1) |
| Express 4 to 5 | 1.7 / 1.1 | 1.4 / 1.0 | 1.0 / 0.8 | 0.8 / 0.8 | 24 (1) / 43 (1) | 24 (1) / 43 (1) |
| Express 4 to 5 verbose | 1.2 / 0.8 | 1.2 / 0.9 | 1.0 / 1.0 | 0.8 / 0.9 | 42 (1) / 54 (1) | 80 (1) / 75 (1) |
| Upgrade batch, one missing | 1.3 / 0.9 | 1.2 / 0.9 | 1.0 / 0.8 | 0.7 / 0.8 | 6 (1) / 12 (1) | 6 (1) / 12 (1) |
| Upgrade batch verbose | 1.3 / 0.9 | 1.2 / 0.9 | 1.0 / 0.8 | 0.7 / 1.1 | 43 (1) / 55 (1) | 81 (1) / 76 (1) |

With the fix native takes about as long as TypeScript or less. The largest
gap is 1.3 seconds, in verbose opencv JSON. Compact upgrade reviews and
vulnerability batches transfer up to twice the TypeScript bytes on native.

Details reports read the source report of every advisory once. Native is much
faster there, with more requests and bytes. Of the 3070 KB that its 164 source
reports take for memray, about 390 KB is printed. The rest is the combined
advisory result (2206 KB), affected versions and ranges (421 KB) and package
groups (45 KB), which the public API always sends and has no option to leave
out.

Two native memray details reports in one minute use 338 of the 360 requests that
a user has per minute, so little else fits beside them. One report costs 167 to
171 units against 56 on TypeScript. An ordinary account has 1,000 units per UTC
day, so 5 such reports fit natively against 17. The daily allowance is from the
backend code, not measured.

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
