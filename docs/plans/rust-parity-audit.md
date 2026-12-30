# Rust parity audit, 2026-12-29

The [conversion plan](rust-conversion.md) tracks fixes and release gates.
This audit compares the built TypeScript CLI and its local MCP server with
the Rust release executable at `a985c237` (0.50.0) on macOS arm64, against
the production services. It replaces the 2026-12-23 Windows audit.

**Result.** Code, discovery, changelog and dependency tools match apart from
the small differences listed below. Package reports do not. The most serious
case is `pkg vulns pypi:opencv-python`: TypeScript opens with 161 advisories
affecting bundled components, and native opens with
`0 regular package advisories affect this version`. It lists the bundled
advisories only from line 139.

## What was measured

Both hosts ran with an existing file-stored login, redirected streams, no
color, and update and skill checks disabled. Each comparison used identical
inputs on one surface. CLI calls started a new process. MCP calls reused stdio
sessions.

| Set | Surface | Paired cases | Both succeeded | Same JSON | Same text |
| --- | --- | ---: | ---: | ---: | ---: |
| Previous audit cases | CLI | 56 | 46 | 36 | 37 |
| Previous audit cases | Local MCP | 55 | 47 | 37 | 40 |
| 0.50.0 report cases | CLI | 16 | 14 | 2 | 1 |
| 0.50.0 report cases | Local MCP | 15 | 13 | 2 | 1 |

Each case contributes one comparison per format. The last two columns include
matching errors. The comparison covers exit status and both output channels,
or MCP `isError` and returned text. It ignores outer whitespace and JSON key
order. Extra fields, wrapped lines and rounding count as differences. The MCP
report set omits verbose `opencv-python`, which did not finish on TypeScript
within the 400-second limit of the test runner.

In the previous audit 48 CLI and 51 MCP texts matched. Most of the drop is new
TypeScript wording that native did not receive.

The production public API was last deployed on 2026-12-27. Two later changes on
its main branch add most of the missing fields and are not in production yet. The
[gap table](#public-api-gaps) says which.

### Reproducing the comparisons

```sh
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
| `pkg_info` | express compact and verbose, verbose batch [express, `cargo:serde@1.0.228`, express], `packagist:monolog/monolog@v3.8.1`, `pypi:opencv-python` compact and verbose | Same facts for the simple packages, with different wording. For opencv, native omits severity and undecided counts and prints 133 lines of individual checks where TypeScript prints a summary. |
| `pkg_deps` | express default and issues, same Packagist tag | Express matched. TypeScript rejects the `v` tag and Rust resolves 3.8.1. |
| `pkg_changelog` | `npm:express@4.20.0`, verbose `4.19.2..4.20.0`, express with limit 1 compact and verbose, limit on a single release | All matched. |
| `pkg_upgrade_review` | Express 5.0.0 to 5.2.1 compact and verbose, batch with Lodash, MCP single-item batch, Express 4.21.2 to 5 compact and verbose, and a batch with `npm:nonexistent-pkg-zzz-123@1.0.0..2.0.0` | Compact JSON matched, including the missing package. Text differs in source links and fenced code. Verbose JSON lacks `changelog.sampledEntries`. |
| `pkg_vulns` | lodash compact, verbose and details; batch [lodash, express]; `npm:express@4.17.1` with scope all and medium severity, and with transitive checks; `npm:@bufbuild/buf-linux-x64@1.49.0` compact and verbose; `pypi:memray@1.15.0`, `pypi:opencv-python` (5.1.0.95) and `pypi:cryptography@42.0.0` compact and verbose; batch [memray, cryptography, `npm:express@4.17.1`, lodash] compact and verbose | No case matched in either format. See the classification below. |
| `pkg_vulns` disputed scope | lodash compact and verbose, and opencv in CLI text | TypeScript lists none for lodash and two disputed findings for opencv. Native rejected the scope. It now lists the same findings, with the same reasons. |
| `vulns` (CLI only) | `GHSA-3ppc-4f35-3m26 CVE-2026-26996 CVE-2099-9999999` compact and verbose | Known IDs matched. Native omits `advisoryResult.status = NOT_FOUND` and words the unknown ID differently. |
| `resolve_target` | `express` compact and verbose | Same text. One JSON score differs by rounding. |
| `read` | express `package.json` lines 1-5, `createApplication`, `lib/application.js` default span and lines 151-300, `site:expressjs.com` `en/resources`, missing | All matched except the CLI line wrapping of the missing-version error. |
| `list` | express file, root and cursor replay, `site:expressjs.com`, missing | Pages and replay matched. The missing version has `details.apiCode` in Rust and `details.graphqlCode` in TypeScript. CLI wrapping differs. |
| `grep`, `search`, `search_status` | Match, cursor replay and missing version; offsets 0 and 2 and missing version; unknown reference | All matched. |
| `code_diff` | Express 4.18.1 to 4.18.2 inventory and patch, and eight kernel.org, Googlesource and Launchpad cases from the previous audit | All matched, including both Launchpad errors. |

## Native defects

The differences found by the audit are fixed.

## Public API gaps

The deployed public API had none of these fields when the audit ran. Its main
branch now serves the rows marked **on main**, after two changes merged on
2026-12-29. Native reads the rows marked **adopted**, which work against
production only once these changes are deployed there. Later changes added bundled
advisory details, evidence references and upgrade review assessments. GraphQL names are the fields the TypeScript client selects.

| User-visible loss | GraphQL field | Public API field | State |
| --- | --- | --- | --- |
| Whether a fix version is an upgrade, a prerelease and published | `upgradePathDetails` | `upgrade_path_details` beside `upgrade_paths`, single and batch | Adopted |
| Grouped undecided checks. Native compact opencv has 186 lines against 72. | `componentCoverage` | `component_coverage` on `VulnerabilityEvidence`, `BatchVulnerabilityAssessment` and `PackageInfoSecurity` | Adopted in `pkg vulns`. `pkg info` still lacks it. |
| Component coverage of each upgrade candidate and platform, in single and batch reports. Verbose text and JSON need it, compact text does not. | `componentCoverage` and `coverageGaps` on `bundledUpgradeGuidance.candidates` and its `profiles` | `component_coverage` on `VulnerabilityUpgradeCandidate`, the batch candidate and their `profiles`, with the profiles' `coverage_gaps` | Adopted |
| Component and progress of each check, and the scheduled retry wording | `coverageGaps` fields `component`, `componentVersion`, `platform`, `progress`, `advisoryIds`, `undecidedAdvisoryIds` and `divergedFixBoundary` | The same fields in snake case on `PackageInfoCoverageGap` | Adopted in `pkg vulns`. `pkg info` still lacks it. |
| Undecided advisories that no component row covers | `undecidedOutsideComponentsCount` | `undecided_outside_components_count` on the single report and `PackageInfoSecurity`. The backend has no batch value and the TypeScript batch does not read one. | Adopted in `pkg vulns`. `pkg info` still lacks it. |
| Severity and bundled uncertainty in `pkg info` | `affectedSeveritySummary`, `affectedMalwareCount`, `undecidedBundledAdvisoryCount`, `versionMatchedBundledAdvisoryCount` and `versionMatchedBundledSeveritySummary` | `affected_severity`, `affected_malware_count`, `undecided_bundled_advisory_count`, `version_matched_bundled_advisory_count` and `version_matched_bundled_severity` on `PackageInfoSecurity` | On main |
| Whether GitHub data is current | `github.availability`, `availabilityCheckedAt` and `observedAt` | The same fields in snake case on `PackageInfoGithubRepository` | On main |
| Component version, platform and advisory IDs in batch reports | Batch `bundledAdvisoryGroups` and candidate `components` | `platform_groups` on `BatchVulnerabilityBundled`; `package_check` on the batch candidate; candidate versions and advisory outcome IDs on the batch component comparison | Adopted |
| Where a bundled library came from and which distribution fixes were checked | `distributionOrigins`, `memberCount` and `uncheckedVendorPatchMemberCount` | `distribution_origins` on bundled groups, component rows and coverage gaps; `member_count` and `unchecked_vendor_patch_member_count` on component rows | Adopted. |
| References that support a source's record | `supportingReferences` | `supporting_references` on original checks and bundled matches | Adopted |
| Which upgrade fixes what on each platform. | `bundledUpgradeGuidance.candidates.profiles` and `bundledAdvisoryGroups.replacementCheck` | `profiles` on `VulnerabilityUpgradeCandidate` and the batch candidate, and `replacement_check` on bundled groups | Adopted |
| Why sources disagree, and the `disputed` scope | `analysis`, `nonAffectingDisagreementCount` and the `disputedOnly` argument | `analysis` on advisories and batch findings, `non_affecting_disagreement_count`, and a `disputed_only=true` query parameter used with `advisory_scope=non_affecting`. The scope enum is closed in v1 and gains no value. | Adopted |
| Upstream advisories for a vcpkg port | `upstreamAdvisories` | `upstream_advisories` on `VulnerabilityEvidence` and `BatchVulnerabilityAssessment` | Adopted |
| Examples of non-affecting advisories in a clean verbose report | `nonAffectingExamples` and `latestAdvisoryModifiedAt` | `non_affecting_examples` on `VulnerabilityEvidence`, with `latest_advisory_modified_at` | Adopted |
| Matching file, source and verified fix for each bundled advisory | `evidence.bundledArtifact` | Per-advisory matches on `VulnerabilityBundled`, embedded through the bundled details selector | Adopted |
| Bundled files that led to excluding an advisory. TypeScript verbose text lists them as evidence of a disputed opencv finding. Native gives the verdict and the reason. | `evidence.bundledArtifact` on non-affecting findings | None. Bundled matches cover affecting findings only. | Not planned yet |
| Related advisories and matched version ranges in batch text. Found while comparing `vcpkg:openexr@3.4.4`; TypeScript added both in 0.50.0. | `relatedAdvisories` and the ranges of each batch finding | `related` and `advisories` on `BatchVulnerabilityAssessment` | Deployed, not read yet |
| Title of each bundled advisory in verbose batches. Native lists the IDs. | Batch `bundledAdvisoryGroups` advisory titles | None. The batch response has IDs and scores for bundled advisories, not titles. | Not planned yet |
| Whether each upgrade review advisory was fully assessed | `assessmentStatus` and `assessmentReasons` | The same fields in snake case on upgrade review advisories | On main |
| `example --explain` | `includeExplanation` on the REST request | An explanation option on `ExampleRequest`. Native returns `UNSUPPORTED_OPTION` before generation. | Not planned yet |

This confirms the three expected gaps: component coverage rows, distribution
origins and upgrade path details. All three are closed on main.

Return bundled matches inside the advisory page. At 0.50.0 TypeScript fetched
evidence beyond the first five entries with one request per advisory. Verbose
`opencv-python` needed 8 report pages and then 124 such requests. This needs no
new backend field. The advisory page can carry eight evidence entries for each
advisory on a larger bundled page. On the development service, a page of 40
findings cost 466 of the 500 allowed. The public API's bundled details selector
embeds evidence the same way.

## Accepted changes

- Planned retirements: `docs`, `code files`, `code read` and `code grep`.
  Native routing, certificate stores and proxy handling are documented
  [migration differences](../implementation/config.md#native-proxy-settings).
- Upgrade review JSON gives resolved versions only when both releases resolved.
  For `npm:express@5.0.0..999.999.999` TypeScript returns
  `currentResolvedVersion` alone. The paired smoke still reports this.
- Useful native additions: `licenseInfo.explanation`, evidence `advisoryUrl`
  and `sourceContentChanged`, sample advisory IDs in batch gaps, and
  transitive severity buckets, affected package count, publications and
  truncation flag.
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
| `contentDigest` and `assessedContentDigest` | Copied source fingerprints. Native keeps `sourceContentChanged`, which states the consequence. |
| `affectedEntryIndices` and `sourceModifiedNs` | Internal positions and nanosecond timestamps. |
| Related advisory `assessmentComplete` | The public API does not send it. Each of the advisory's evidence rows keeps its own `complete`. Found in verbose JSON for `vcpkg:openexr@3.4.4`, which therefore does not match exactly. |
| Finding `relationship` | Always `PACKAGE` for these rows. Related advisories have their own list. |
| Transitive `calculatedAt`, per-package `nonAffectingCount`, and `publishedAt` and `modifiedAt` on each row | JSON only. The approved public API design leaves them out. |
| `changelog.sampledEntries` | Repeated all four entries of `changelog.entries` in the Express 5.0.0 to 5.2.1 report. |

SHA-512 values of replacement artifacts and archive reader revisions belong to
the same group but did not occur in these cases. The per-platform `profiles` are the largest TypeScript-only field in
verbose memray JSON (64 KB of 296 KB). Their verdicts are needed, but choose
the public selection by what a reader uses instead of copying every field.

## Timings

The report cases ran one at a time from one machine, with no other request
from this audit running. Compact values are medians of three runs, verbose values are
single runs. Response size is decoded bytes over all requests. Values are
TypeScript / native in seconds.

| Case | CLI text | CLI JSON | MCP text | MCP JSON | Response KB, text | Response KB, JSON |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| memray | 3.3 / 2.8 | 3.0 / 2.9 | 2.9 / 2.6 | 2.5 / 3.2 | 64 / 55 | 81 / 55 |
| memray verbose | 52.9 / 20.3 | 53.1 / 28.8 | 76.8 / 25.1 | 59.1 / 24.0 | 732 / 183 | 791 / 183 |
| opencv-python | 5.6 / 3.5 | 4.2 / 3.3 | 3.8 / 3.2 | 4.4 / 3.8 | 58 / 33 | 73 / 33 |
| opencv-python verbose | 422.3 / 31.5 | 433.8 / 29.3 | over 400 / 32.1 | over 400 / 32.3 | 1440 / 152 | 1446 / 152 |
| cryptography | 2.6 / 2.0 | 2.4 / 2.0 | 2.1 / 1.9 | 1.9 / 2.1 | 46 / 59 | 75 / 59 |
| cryptography verbose | 17.6 / 3.9 | 18.1 / 4.2 | 17.8 / 4.3 | 16.7 / 3.7 | 372 / 85 | 516 / 85 |
| vulns batch | 4.6 / 4.3 | 4.3 / 3.9 | 3.7 / 3.8 | 3.7 / 3.6 | 119 / 74 | 133 / 74 |
| vulns batch verbose | 6.6 / 3.1 | 4.3 / 3.2 | 6.8 / 3.6 | 3.5 / 4.8 | 327 / 74 | 436 / 74 |
| pkg info opencv | 3.4 / 2.4 | 3.0 / 2.4 | 3.3 / 2.6 | 3.0 / 2.6 | 17 / 16 | 15 / 17 |
| pkg info opencv verbose | 3.5 / 2.6 | 4.0 / 2.5 | 2.8 / 2.5 | 2.8 / 2.5 | 20 / 17 | 16 / 17 |
| Express 4 to 5 | 1.5 / 0.9 | 1.1 / 0.9 | 0.9 / 0.9 | 0.6 / 0.8 | 26 / 45 | 26 / 45 |
| Express 4 to 5 verbose | 1.3 / 0.9 | 1.2 / 1.0 | 0.9 / 1.0 | 0.6 / 0.9 | 44 / 57 | 84 / 80 |
| Upgrade batch, one missing | 1.2 / 0.8 | 1.2 / 0.9 | 0.9 / 0.8 | 0.6 / 0.8 | 6 / 12 | 6 / 12 |
| Upgrade batch verbose | 1.2 / 0.8 | 1.1 / 1.0 | 1.0 / 0.9 | 0.7 / 1.1 | 45 / 58 | 86 / 81 |

Native is faster in verbose vulnerability reports mainly because it returns
less: it made 8 requests for memray where TypeScript made 35. Measure again
after the missing fields are added. Compact upgrade reviews transfer about
twice the TypeScript bytes on native. The disputed scope had no native request
to time.

## Local checks

- Every paired `--case` run passed in unauthenticated mode: auth, package,
  code and example cases. The only reported known difference was the
  `search.offset` maximum. Tool names, descriptors, the guide and server
  instructions matched otherwise.
- The full unauthenticated CLI suite and MCP registration passed for the
  native executable and for the built TypeScript CLI. The Windows
  `resolve --help` failure does not occur on macOS.
- `example --explain` and the example output were checked against the loopback
  fixture. No paid operation ran.

## Limits

This audit covers one platform. It did not run the setup comparison scripts,
the Rust workspace tests, Settings and Doctor comparisons, or a real keychain
sign-in. It also did not exercise signed upgrades, the hosted MCP deployment,
live paid requests, every registry, vcpkg advisories, all pagination races or
every optional field. Other work ran on the machine during the timings, so
treat small differences as noise. Live results change with the data. Repeat
the [candidate checks](rust-conversion.md#candidate-acceptance) on the release
revision.
