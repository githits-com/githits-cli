# Rust workspace

The root Cargo workspace builds the experimental GitHits Rust CLI and libraries. The
published CLI and MCP package remain TypeScript.

| Crate | Ownership |
| --- | --- |
| `githits-api` | Typed requests and responses for the GitHits public API, HTTP errors, timeouts and request diagnostics. |
| `githits-tools` | Tool definitions, package target parsing, API group selection and shared text and JSON output. |
| `githits` | Command parsing, stdio MCP adaptation, service configuration and local credential lookup. |

## Native host adapters

The binary shares the package report lifecycle for changelog, dependencies and
vulnerabilities. The CLI adapter checks credentials before running the command,
writes text or JSON, and builds the shell retry from the original arguments. The
stdio adapter validates the shared schema, calls the tool, and builds the MCP
response and retry action. Credential and validation precedence stays specific
to each transport. Each tool supplies its own request and formatting options.

The CLI starts TLS preparation after credential lookup and client setup
succeed for HTTPS tool and settings commands. A Tokio blocking task calls the same
AWS-LC provider used by rustls. It does no network or credential work.
Runtime shutdown waits for it before AWS-LC releases shared state. Actual TLS
connections still perform their own random generation and verification.
Local commands and stdio MCP requests skip this preparation.

The binary's terminal module detects the width of the selected output stream
and applies `NO_COLOR` to stdout. Commands retain their existing defaults for
redirected output. The tool library accepts width and color as formatter inputs,
so embedding hosts can supply their own terminal policy.

Bare `githits mcp` prints setup instructions when both stdin and stdout are
terminals. Redirect either stream to serve stdio instead. Explicit
`githits mcp start` always serves stdio. Both entry points share startup,
including installed skill maintenance. Interactive help skips server startup.

The stdio MCP adapter uses `rmcp` for both the legacy `initialize` lifecycle
and `2026-07-28` discovery with per-request metadata. Legacy negotiation
includes the `2024-10-07` revision echoed by the TypeScript local host. Both
lifecycles publish the native callable catalog and the same `quick_start`
guide. Modern peers can discover the Skills extension, list and get the
canonical `githits-mcp` skill, and read its Markdown at
`skill://githits-mcp/SKILL.md`. The modern resource listing, template, and
directory expose the same file. These methods are served directly from the
embedded contract and require no credentials.

The binary's `proxy` module reads [native proxy settings](config.md#native-proxy-settings)
and builds the HTTP transport for OAuth, account settings, update checks and
the public API. `ApiClient::with_http_builder` accepts the host's transport
while the API library retains redirect, retry and deadline policy. Embedders
can continue using `ApiClient::new` without the CLI's environment policy.

The native host selects trust for the public API, account settings, OAuth
and npm updates when constructing the shared HTTP transport. On Linux
without explicit PEM settings it loads usable system roots, choosing bundled
Mozilla roots only when that set is empty. Linux PEM overrides, macOS and
Windows use the platform verifier. All paths verify certificates and hostnames.
See [native TLS trust](config.md#native-tls-trust) for platform configuration.

## Shared MCP contract

The TypeScript tool factories own stable names, descriptions, Zod inputs and
annotations. The TypeScript guide builder owns the default quick-start text.
`bun run plugins:generate` takes the stable catalogue and guide from an
in-memory TypeScript MCP server. It writes the packaged asset at
`crates/githits-tools/data/mcp-contract.json` and refreshes the MCP skill body.
The generator takes the Skills catalog entry from the TypeScript SDK using
the same complete UTF-8 bytes that it writes as the public Markdown, so the
embedded frontmatter, byte size and SHA-256 digest agree with TypeScript.
`bun run plugins:check` checks both products against the authored source.

Cargo embeds the generated contract from inside the crate. Rust callers can
inspect the whole stable catalogue by name through `tool_definition()`.
`definitions()` returns the descriptors for the implemented tools. Hosts that
also expose `quick_start` can return `quick_start_guide()`, advertise
`mcp_server_instructions()`, and publish each definition's `meta`. A host
can obtain the skill catalog entry and Markdown through `mcp_skill()`. The Rust
suite checks the advertised `grep`, `pkg_info`, and `pkg_changelog` schemas
against native input support.
The Rust catalog uses the native public API limits for read, search, and search
status wait descriptors. The generated JSON records the TypeScript GraphQL
limits.

## Embedding

An embedding host can depend on `githits-tools` and register the entries returned
by `definitions()` in its own tool registry. Each entry supplies a name,
description, JSON Schema and four tool annotations. The host can deserialize the
arguments as `PkgInfoInput`, select one or more specs with `PkgInfoInput::specs()`,
and parse each with `Target::parse()`.
Run `Target::run()` with the host's `PackageApi` implementation. Use
`format_pkg_info_json()` for the JSON result contract, `format_json()` for
just the successful overview, or `format_text()` for its text. Text takes
the host's width, color setting and clock through `TextOptions`.
Use `Target::run_info_batch()` with `PackageBatchApi` and
`format_pkg_info_batch()` for an ordered set of results and errors. The host
supplies any retry action. Set `TextOptions.vulnerability_syntax` to give the CLI
or MCP calls that list a release's advisories, fixes and reasons. Leave it unset
for a host without an advisory tool.
Invalid inputs and API failures return a `ToolError` with the shared error
message, code, retryability and structured details. Its JSON and text
formatters are shared across adapters. The binary supplies local credential
and command recovery instructions to the formatter.
For an unavailable version, `with_version_retry()` selects a published version
and lets the host format the retry action for both text and JSON.

The `ApiClient` implementation from `githits-api` is re-exported by
`githits-tools`. It takes a base URL, a provider that
supplies a bearer credential per request, and a diagnostics callback.
Diagnostics contain method, path, status when available, duration and response
byte count. The libraries read no configuration files, environment variables,
or keychain entries. An embedding host is responsible for credential lookup,
storage and renewal. The integration test in `githits-tools` uses its public
exports to register, execute and format `pkg_info` with a mock API.
API problems use typed codes and recovery fields. Validation errors include
the public problem reason when present and its code in `details.apiCode`.

The `githits_api::advisory` module reads source advisory IDs independently
of package-version assessments. `AdvisoryRequest::new` trims and validates
one case-sensitive ID before authentication. `AdvisoryApi::advisory` returns
one page of whole package groups from `GET /v1/vulnerabilities/{id}`.
The client requires an API with both advisory selectors. The first page
selects `github_project_records` for case-sensitive `GHSA-`
IDs and `advisory.source_metadata` for detailed reports. Continuations
pass the original opaque cursor and omit both additions. The default is
five package groups. The API accepts up to seven with project records
and eight otherwise. Keep project declarations, source evidence and
imported associations separate. Project records alone can establish a
match. An empty project array means no exact matches, while a failed
project read has a `github_project` diagnostic. An empty package page
does not establish safety. Lookup problems retain available package
counts and coverage, public diagnostics and ambiguity candidates.

The binary supplies API client attribution when it opens a client. For MCP
tools, it scopes the agent identity supplied by `rmcp` to the current tool
future. Modern clients provide it per request and legacy clients provide it
during initialization. Without an MCP client identity, the binary uses the
same agent environment probes as the TypeScript CLI. Caller cancellation drops
the corresponding tool future and releases its pending HTTP work. The API
client limits connection setup to 30 seconds. Its default 250-second request
deadline includes connection setup and response body consumption. This gives
the public API up to 240 seconds for backend work and its own response, with
10 seconds for transport before the client times out. Fly's HTTP idle timeout
is 270 seconds. Every route without its own deadline uses the default,
including dependency queries, research, code diff and upgrade reviews.
Example generation uses 245 seconds. Indexing requests use the wait-based
budgets below. When a local request deadline expires, JSON errors include
`details.timeoutMs` with that request's configured duration. Advisory lookup
diagnostics carry `timeoutMs` alongside the code. A gateway 504 alone
does not establish that the local deadline elapsed.

The binary follows the [local session attribution contract](config.md#request-session-identifiers).
The host resolves its session once per process at the first request. Linux
reads the process session and controlling device from procfs. macOS reads the
controlling PTY name and inode. MCP startup validates the explicit override
without discovering the terminal. Request diagnostics omit agent and session IDs.

The `GrepApi` boundary sends a single `POST /v1/grep` per page. The caller
supplies ordered targets, matching controls and an optional cursor. The public
API owns target expansion, search and continuation. The server budget is
30 seconds plus the first-page preparation wait of up to 210000 ms. The
client allows at least 120 seconds, or five seconds beyond the server budget
when longer. Continuations use the 120-second client deadline without adding
preparation wait. `GrepProblem` preserves the API's search error code, HTTP
status, retry guidance and any structured preparation issues so the host can
render recovery without making a second request.

The `ListApi` boundary sends one `POST /v1/list` per page with the caller's
target, paths, filters, wait and optional cursor. A page with more entries
must provide a nonblank cursor. The public API owns the page-size default and
the cursor format. The client allows at least 120 seconds, or five seconds
beyond the server budget of 30 seconds plus the requested wait when that
deadline is longer. This also applies to continuations. `ListProblem` preserves
an indexing reference and the repository URL and commit SHA when the public
API supplies them.

The `SearchApi` boundary starts discovery with `POST /v1/searches` and reads
existing sessions with `GET /v1/searches/{search_ref}`. Both calls share the
public evidence selectors. Result, source and progress snapshots are separate
optional groups. A terminal observation can retain its reference and latest
result. Pass the reference as one opaque operand and change query or page
parameters only by starting a new search. Status diagnostics show the route
without the reference. The client rejects waits above 210000 ms before sending
a request and uses the same indexing deadline as list.

The `DependencyApi` boundary reads one package release through
`GET /v1/packages/{registry}/{name}/dependencies`. A request can select direct
items, declaration groups, graph, importers, and issues independently. Maven
JSON also selects `package.registry_repository` for the root release and emits
`registryRepository` when available. Text and other registries omit this selector.
Dependency targets use the full package registry list, including NuGet,
Maven, Packagist and Pub. Graph nodes and importers can use additional
namespaces such as `flutter_sdk`, which is not an addressable package registry.
The lifecycle filter applies to declaration groups. Traversal depth applies to
graph-derived evidence. Interpret graph indices against the returned node array
and preserve unavailable evidence separately from empty evidence.

For embedded dependency JSON, deserialize `DependencyInput`, validate with
`prepare()`, and call `DependencyQuery::run()` with a `DependencyApi`.
`DependencyOutcome::json()` projects the selected groups and graph facts into
the shared tool envelope. Compact requests select direct dependencies only.
Report versions and requested depth retain their separate meanings. Provenance
requires an unambiguous graph identity. Version recovery uses the typed
suggestion array when the API supplies it and keeps API prose for display.
`DependencyOutcome::text()` uses the same projection and selects the CLI or
MCP follow-up wording from its text options. Compact text reports hidden group
names without expanding all group rows.

With two to 30 positional coordinates, the native CLI runs one direct
vulnerability check per submitted position in a single
`POST /v1/packages/vulnerabilities/batch` request. For example:

```sh
githits pkg vulns npm:express@4.18.2 npm:lodash@4.17.21
```

Every coordinate requires an exact version. Duplicates count toward the limit
and cost one lookup per position. The API owns exact release matching and
verified upgrade paths. The CLI requires a version before sign-in. The service
rejects selectors such as ranges at their submitted positions so other results
survive. The CLI accepts `--verbose` for full aliases, scores and gap details
and `--json` for the full ordered `results` array. Each row identifies the input
`target` and contains an `assessment` or the error, code, retryability and problem
details. The required `assessment.version` is the release actually inspected,
including any vcpkg revision, or null when unconfirmed. A finding owns its
`osvId` and `sourceUrl`. JSON preserves the nullable `summary` and the
`fixedInVersions` list, including an empty list. Text hides placeholder titles
and separates source-reported fixes from verified package upgrades. Text
opens with how many targets are affected, then each target with the verdict of
a single report. Both come from `vulnerabilities/outcome.rs`. The batch response
gives each bundled component a count but no advisory IDs, so with several
components the verdict says that they are affected without a total. Text
uses the TypeScript batch layout: an indented body per target and the
single-report advisory block (`batch_advisory_blocks`) for each finding, which
states a missing fix on every finding and shares one publication `Links`
section across the batch. CLI text adds a `githits vulns` lookup
row to unresolved advisory checks, capped like the TypeScript row (see
`package-vulnerability-assessments.md`).
Each publication retains its `originalId`,
`sourcePublisher` and `url`. Compact affected findings name one publication,
preferring the representative ID and then a non-OSV publication. Other
findings, and every finding in verbose text, reference the batch's
`Advisory sources` section. The source URL appears only for a finding without
a citable publication. Verbose text adds aliases and coverage gap reasons. Missing scores are labeled unrated. Whole scores use
integer JSON numbers. Coverage gaps keep their own advisory IDs.
The batch endpoint owns distinct advisory counts across installed versions
of each bundled component. Text separates those summaries and candidate
upgrade verdicts from the release's direct findings. JSON exposes
`bundledAdvisoryGroups` with `installedVersions` and `bundledUpgradeGuidance`
under each assessment, preserving the component comparisons and coverage gaps.
Version recovery targets only the missing pin and preserves output flags.
JSON retains the API problem metadata alongside the recovery action.
Failed lookups preserve successful siblings on stdout and set exit
status 1. Unknown or unsupported assessments remain evidence with explicit
incomplete coverage. Missing or misindexed rows fail the whole call.
Native MCP `pkg_vulns` accepts `targets` with 1–30 pins through the same
batch query. It translates indexed errors to TypeScript tool codes, keeps
the original API code in details when changed, and marks all-failed batches
as tool errors. The CLI keeps native API codes. A single positional coordinate
or MCP `target` retains the single release report below.

`VulnerabilityApi` reads package advisories through
`GET /v1/packages/{registry}/{name}/vulnerabilities`. The shared tool requests
the regular-only page and bundled component groups for every supported registry.
The first page selects `vulnerabilities.upgrade_guidance` for JSON and
for affected or all text. Compact text leads with package upgrades and
summarizes each installed component version across platforms and files.
Count an installed advisory as fixed only if every component clears it,
including candidate-only comparisons that mention the installed ID.
Upstream counts preserve conflicting results and qualify sampled gaps.
Verbose text includes the match basis, uncertainty flags, abbreviated
upstream commit and files. Guidance JSON retains all public comparison
fields, including installed versions. The public guidance response omits Git
fix boundaries.
JSON preserves the corresponding fields, including the artifact path and full
commit, and lists advisory IDs. Verbose reports name the files, sources and
verified fixes of each bundled advisory. Full JSON adds its dates and aliases
from the combined affected page, joined by group member ID. The public API owns registry admission, distinct
counts, group membership and row classification. It supplies each bundled
group's highest score and advisory IDs grouped by severity band, score and
score type under `component_severity`. Both formats separate Related rows
whose applicability to the inspected release is unproved. A verified vcpkg
source fix identifies the release whose source contains the upstream fix.
Verbose text and JSON also show the candidate source and upstream fix commits
when provided. When offering full reports, the CLI links to the first direct
advisory if it has no publications, or the first Related advisory if no direct
ID is present.
Every surface paginates Related rows independently of the package page and
lists every Related row. In a combined request, `limit` controls only the
package page. Requests never set `transitive_advisory_limit`, so compact MCP
lists every transitive row, as the CLI does.
Package advisory pages select coverage for row-level completeness in text and JSON. Compact JSON carries the score buckets
under `componentSeverity`. It
includes the relevant advisory record URL and keeps Related rows outside the
direct package counts. The headline counts each distinct bundled advisory once,
at its highest severity. Text orders findings by severity band, score and ID.
JSON orders them by band and publication date. Text counts advisory IDs per band. Verbose JSON uses
the score buckets to attach severity to each advisory. The client preserves
the resolved version and opaque cursor for each selected advisory list. The native
`pkg vulns` command and `pkg_vulns` MCP tool share this report.
Package overviews select `security.source_checks`. Vulnerability reports select
`vulnerabilities.source_checks` on the first page only. Both selectors include
known collection times. The shared formatter maps status `found` to the existing
`READ` state in JSON. Compact text is one sentence: sources with records, sources
without, then those not read.
Verbose text shows the lookup and collection history independently. Compact
JSON keys `corpusChecks` by source. Detailed JSON preserves ordered rows,
including nullable collection times. A lookup can find records even when a
refresh failed or no advisory affects the release.

When the REST summary supplies `coverage_gaps`, compact text groups unresolved
advisory IDs by shared guidance and shows report-wide notices separately.
Compact JSON counts gaps by check and reason under `summary.coverageGapCounts`
and includes available advisory IDs. `summary.coverageNextSteps` retains distinct
actions and retry times. Verbose text shows the messages and
recovery steps. Verbose JSON preserves the check, reason, message, next step,
and any advisory ID and retry time under `summary.coverageGaps`.
Both offer a typed retry when the API supplies published version alternatives.
Advisory pages include `vulnerabilities.evidence` except when the combined
page supplies only the bundled source order for non-verbose text. The package
and upgrade reports share publisher attribution, URL validation and reference
numbering. Compact release checks prefer the representative publisher over
an alias or mirror. Verbose reports include individual checks, assessment
completeness and any truncation. The API supplies the relationship per check,
not for the whole finding.

Direct, Related, bundled, dependency, batch and upgrade findings name the source
of their original report in `advisory_source`, and JSON gives it as
`advisorySource`. CLI `--details` and MCP `details=true`
additionally read these reports with `POST /v1/vulnerabilities/reports/batch`,
each distinct ID and source once, up to 100 per request. Two findings can share
an ID and cite the reports of different sources. A report that its source does
not have, or has only under an alias, is a `NOT_FOUND` error of its finding.
Some sources never give some fields: the CVE List gives no aliases, Packagist no
severity or credits, and only OSV gives related and upstream IDs. JSON leaves
these out and names them in `unavailableFields`, and text states them once per
section, because an empty list would be a claim.
Source arrays preserve advisory page order in JSON. Direct text reports follow
the ranked findings. Bundled reports use the combined affected page filtered
to group IDs in JSON and non-verbose text, and the order of the matches in
verbose text. Non-verbose details text requests only the
advisory list for that ordering. Whole severity scores use integer JSON numbers.
The reports are independent of the assessed release. Errors remain visible
alongside successful reports. A missing or failed report makes the CLI exit 1
after writing the assessment. MCP keeps the assessment as a successful tool
result. A failed request is an error of each finding in it. Authorization
failures stop the whole report.
Dependency advisories require a separate lookup.

CLI `--transitive` and MCP `include_transitive: true` add findings on
resolved direct and indirect dependency versions, except for vcpkg. Scope
selects rows, minimum severity filters both assessments, and withdrawn
dependency advisories are always excluded. The initial request selects
`vulnerabilities.transitive.advisories` (includes counts) and
`vulnerabilities.evidence` for publication links. JSON, and text in the
non-affecting, unknown and all scopes, selects
`vulnerabilities.transitive.advisories.ranges` instead, which adds the affected
ranges of each advisory. Text prints them as `affected` under every row that is
not affected, in compact output too, because they say why the resolved version
is not affected. An affected row keeps its matched ranges and its fix. The API
returns up to ten ranges: text counts the rest, and JSON adds
`affectedVersionRangesCount` and `affectedVersionRangesTruncated` to
`affectedRanges`. The API client also exposes
`vulnerabilities.transitive` for counts alone. Neither graph selector nor the
row limit travels with package or Related cursors. No request sets
`transitive_advisory_limit`, so CLI, MCP and JSON all receive up to the API
maximum of 500 findings; text reports when that maximum leaves rows out.
The graph uses the shared 250-second client deadline. MCP emits a progress
notice when the caller provides a progress token.

JSON `transitive.summary.totalPackagesAnalyzed` counts resolved versions.
Affected, non-affecting and unknown totals cover all scopes. Package,
occurrence and severity counts cover the full selected scope, including rows
omitted when `transitive.truncated` is true. Per-package occurrence counts
are only populated for complete lists. An unavailable requested graph is
`transitive: null`, distinct from a zero count and an unrequested graph.
Dependency occurrences follow the [assessment contract](package-vulnerability-assessments.md).
JSON omits nonpositive or absent severity scores, false malware flags,
implied statuses and empty reasons. It preserves unfamiliar
status and reason strings. Text explains a reported fix disagreement on confirmed
matches and omits unrecognized assessment reasons. It points to the host's
unknown-scope option when unresolved rows are excluded.
In unknown scope, the dependency report points to reasons only when it
shows them. Rows without reasons say the finding could not be evaluated.
The API supplies matched ranges, publisher fixes and original links. JSON
keeps publisher fixes in `fixedIn` and maps `higher_fixed_versions` to
`fixVersionsAboveResolved` in the checked order, including an empty list.
Checked fixes require an affected row and a nearest fix in that list.
Inconsistent evidence fails the request. Text shows the nearest confirmed
higher fix when available. Verbose text lists the remaining checked higher
versions separately, preserving order. Verbose rows that do not affect the
resolved version show the publisher fixes as `advisory fixes`.
The API does not expose graph calculation time, per-package excluded counts,
full historical advisory ranges or dates.
The native projection shares the direct scope, fix evidence and candidate status.
A report with no affected findings marks source coverage and feed freshness
unknown only when no source checks are supplied. The upgrade review action uses the sole
distinct report candidate when available. It keeps `TARGET` when the report
has zero or multiple candidates. The REST projection lacks the GraphQL
publication sample and latest advisory edit. Native text and JSON omit those
fields and retain the advisory IDs supplied by REST.

Use the `pkg_changelog` definition and deserialize tool arguments as
`ChangelogInput`. Call `prepare()` and run the resulting query with the host's
`ChangelogApi` and `PackageApi`. The native CLI and MCP share
`ChangelogOutcome::text()` and `ChangelogOutcome::json()`. The text options
carry the caller's width, color setting, and retry syntax.

The `ChangelogApi` boundary reads publisher notes and parsed statements through
`GET /v1/changelog`. The shared tool requests only the active view and collects
all matching statement pages, checking ordered positions, release identity
and page progress. After a full first page it reads up to three subsequent
pages concurrently and validates them in offset order. A short nonfinal page
discards later reads and resumes serially from the returned offset. With no
tier filter, counts reflect the collected labels,
which may arrive between pages. Exact selections keep package inspection as the authority for
release metadata, `hasChangelog` and version recovery. The statement view pins
`/v1/changelog?version=...` to the resolved release on every page, even without
notes. It needs neither recent releases nor bodies. Pub follows the same exact,
latest and range selection rules as the other package registries.

Changelog and upgrade statements share commit citations (`commits` and
`commitsOmitted`), release generation status and reason, and analysis notices.
Pending analysis offers a host-specific retry. For unavailable analysis, text
explains recognized reasons and uses a generic message for unfamiliar ones.
JSON retains the original reason when supplied. A generated release with zero
statements does not establish that nothing changed. Changes to generation
evidence across pages invalidate the selection.

The `UpgradeReviewApi` boundary sends one `POST /v1/package-upgrade-reviews`.
Use the stable `pkg_upgrade_review` descriptor with `UpgradeReviewInput`, then
prepare and run the query with the host's public API client. The query accepts
one pair or an ordered batch of up to 30 nonblank pairs. Requests preserve
duplicates and select direct security, dependencies and compatibility.
Transitive security is selected by default and dependency issues are opt-in.
The CLI command `pkg upgrade-review` and stdio tool `pkg_upgrade_review` share
one formatter, with caller width, color, verbosity and follow-up syntax.

Both JSON views expose the registry's `latest_version` as `latestVersion`
when supplied on the aggregate row. The requested target remains independent.
An unknown latest version is omitted. No separate package lookup is needed.

Both direct security publication selections include `security.bundled_components`.
The service returns one row per component with known advisories in either
release. Both JSON views map `unchanged_count` to `notAddressedCount`, which
includes fixes that could not be verified. Use `target_affected_count` directly
for the known findings on the target. Unknown counts and versions remain null.
A null component list adds no output. An empty list stays empty in JSON.

Every request selects `risk_coverage` and `migration_guides`. The aggregate
applies a single `changes` selection (focused by default) across the range.
Compact batches select `changelog.statements.coverage` without items or
release entries. Single previews and verbose text select release metadata and
`changelog.statements.classification`. Verbose JSON adds full statement and context
text and release bodies. Statement coverage drives the release list even when
the sampled entries omit a version. The standalone changelog and upgrade
review share quote rendering, classification notices and item projection.
Upgrade reviews reserve two columns for nesting that output under each release
when at least 20 columns remain for the shared renderer.
Changelog and upgrade-review JSON write whole confidence and severity scores as integers.
Upgrade reviews need no changelog pagination. The JSON projection maps
`items_no_impact` to `changelog.riskCoverage.unitsNoImpact` and preserves API
order. Text ranks by descending confident action count across the unfiltered
range, retaining input order for ties. Empty coverage cannot establish safety.

Compact reports select `security.direct.publications` and show up to two confirmed
direct target advisories per review, with severity and original links when
available. The [shared formatter](pkg-upgrade-review.md#other-evidence-and-fact-reporting-rules)
prints a shared URL once across the batch.

Every review selects `lifecycle` for current and target releases independently
of security assessment availability. The shared formatter presents
[release support and registry notices](pkg-upgrade-review.md#release-support).
Verbose text and JSON select `security.direct.all_publications`
and, when transitive checks are enabled, `security.transitive.publications`.
Direct findings own their original links. On transitive rows, match a
publication's `finding_id` to the displayed advisory ID. Its `advisory_id`
identifies the original publication. Include linked finding IDs omitted from the
dependency's display list on that same row. Direct IDs may be null. Preserve
that distinction instead of attributing a publication to an alias. JSON retains
every returned publication in verbose mode. See the [compact JSON contract](pkg-upgrade-review.md#compact-json-for-triage).

The public API gives a comparison row (added, fixed or unchanged) no assessment.
Verbose text takes the status and reasons from the same advisory of the release
that the row is about. The projection keeps public release entries with their known bodies. Keyword
matches do not stand in for statements or the sampled release set. All 13
package registries support upgrade reviews, including Pub with the default
transitive security selection. Shared report validation preserves numeric
Git tags for Swift and Packagist and adds a lowercase `v` to bare numeric
Go versions.

The `ResolveTargetApi` boundary uses `POST /v1/experimental/targets/resolve`.
Embedders validate inputs with `ResolveTargetInput`, run the prepared query, and
use its shared JSON projection. Text requests select details and availability;
verbose text and JSON also select ranking. JSON uses lowercase registry names
and writes whole ranking values as integers within the JavaScript safe integer
range. Fractional scores retain the supplied value. The result preserves public
replay addresses and source-owned ambiguity, confidence, and malicious-content
decisions. Use `next_target()` for direct continuation, which requires a
nonambiguous exact or high best match with an allowed malicious-content decision
and a target accepted by native search. The Pub registry filter uses the same
request as other package registries. A separate canonical key cannot be
reconstructed from a replay URL.

The native CLI command is `resolve` and the stdio tool is `resolve_target`.
They share candidate grouping, evidence and safety gates. The formatter uses
the host's next-tool syntax, including docs mode for a selected site. The CLI
returns status 1 when no best identity is found, with the result on stdout.

The `CodeDiffApi` boundary sends one `POST /v1/code/diff` with the default
deadline. Set a package registry and name with both versions, or a repository
URL with both Git refs. Select `files` for inventory, `files.stats` for line
counts, or `files.patch` for patch content. Successful replies retain the
inventory and report optional content failure separately. `CodeDiffProblem`
preserves the comparison side, repository identity and ordered version or ref
alternatives when the API supplies them. The tool selects `resolution_details`
for both package diff formats and repository JSON. Plain repository text
needs no release assessment. A failed raw comparison preserves both resolved
endpoints together. The CLI writes release notices to stderr so stdout
remains usable as a patch or inventory.

For embedded code diff, use `CodeDiffQuery::prepare_cli()` with a range or
`CodeDiffMcpInput::prepare()` with separate endpoints, then run the prepared
query with a `CodeDiffApi`. The tool library owns shared validation, repository
normalization with search, and the JSON projection. The public code diff endpoint
decides which repository hosts it supports. Package comparisons use the full
package registry list, including Pub.
`CodeDiffOutcome::json()`
retains the selected view and coverage, and binds raw patch placeholders to the
returned Git-quoted path. `code_diff_retry()` returns the failed side and typed
replacement so hosts can render their own command or tool action.

`pkg_info` requests package metadata, the selected release, downloads, GitHub
metadata, advisory history and `selected_version.lifecycle`. Both single and
batch requests select `security.assessment` for completion and reasons,
`security.severity` and `security.components` for the counts of affected and
undecided advisories, and `security.coverage_gaps` for unfinished checks.
`format/security.rs` renders them as described under
[overview undecided counts](package-vulnerability-assessments.md#ordinary-package-findings-and-related-matches):
the Vulnerabilities field counts the checks about advisories, and only checks of
the whole release print below it. When only reasons are available, an incomplete
assessment explains them. The package summary JSON keeps each gap's check,
reason, message, next step, progress and optional retry time.
`package.github_repository.availability` adds whether GitHub still serves the
repository and when that was read. Text says so only for a missing or replaced
repository.

`selected_version.registry_repository` identifies the package registry
separately from the source repository. A supplied version can be a selector
such as Go's `latest`, so both explicit and default lookups select
`selected_version.registry_latest_difference` to explain a skipped release
without choosing a different version in the client. A skipped latest release,
an explicit selection or an assessment marked non-latest uses
`vulnerabilities.affectsSelectedVersion`. Only the default latest release uses
`vulnerabilities.affectsLatest`. This distinction leaves unpinned package-wide
history unchanged.

Compact text selects `selected_version.license_info` for the display label or
release license. JSON and verbose text select its `.evidence` group, which
includes the base facts, publisher statements, recorded checkout and repository
evidence. The read formatter renders exact file locators for search and license
reports. Paths containing control characters appear as escaped evidence only
because the read route rejects them. Set `TextOptions.read_syntax` for the calling host.

Only explicit verbose requests select `selected_version.license_info.artifacts`.
This can initiate acquisition of missing originals. Each archive has a URL and
a nullable SHA-256. To match TypeScript, text and JSON show the digest with
each file alongside its raw path and original availability. An archive without
matching files keeps its URL and an empty JSON file list, with no digest shown.
Native output omits the reader revision, which the public response excludes.
The recorded checkout state comes from `inspection.status`. Neither host
requests file content.

Compact text requests only the advisory history total. JSON and verbose text
also request `advisory_history.recent`. JSON retains the public explanation
and qualified policy terms when available.
Default lookups in these detailed modes request `selected_version.recent_changelogs.body`
for up to three summaries. Explicit versions request only the selected-release
changelog body and include `version_recovery` in all modes for registry latest
on a version miss. Optional public API data is omitted from JSON when
unavailable. Only `advisory_history.total` counts active OSV advisories across
releases. The release assessment's `security.package_vulnerability_count` includes
shipped code and all verdicts, so it cannot substitute for package history.

The native hosts share lifecycle projection and formatting in `githits-tools`.
The upstream schedule comes from the inspected release. Info shows the support
overview, and vulnerability reports and upgrade reviews emphasize end-of-life
and disputed schedules in compact text. All JSON views retain claims, freshness
and gaps separately from registry notices and advisory coverage.
The gateway supplies dated `security_evidence` and undated `status_evidence`.
Both use the same release verdict even when `ends_on` is null. The native
client omits absent `statusEvidence`. Compact JSON also omits empty
observations and keeps source, status and observation time for each claim.
Verbose JSON preserves empty arrays, authority and collection method. A date gap identifies only the source
of a missing date.

### Grep

Register the `grep` descriptor from `definitions()`. Deserialize the arguments
as `GrepInput` and call `prepare()` before opening a network connection. It
preserves the caller's ordered targets, checks the wait limit, applies the
first-page default of 30000 ms and sends a zero wait when continuing a page.
Run `GrepSearch::run()` with the host's `GrepApi` and text options. JSON keeps
the ordered result evidence and includes `contextClamping` when requested
context was capped. Text uses the same sources, read locators and recovery
facts. The `fields` query selects resolution details for package release
notes and for JSON containing package or repository inputs. Only exact and
prefix package paths need path warnings. Both formats show pending work and
use indexing estimates for retry waits, including on continuation pages.
A missing selected array is a malformed response. An empty array is valid.

### Read

Register the shared `read` descriptor and deserialize calls as `ReadInput`.
`prepare()` validates the request and applies the MCP file span cap before
the host calls `ReadQuery::run()` with its `ReadApi` and text options. The API
client sends one `GET /v1/read` with the exact target, optional path, inclusive
range, and wait. Read accepts 0–210000 ms and sends a 30000 ms default.
The client uses the same indexing deadline as list.

The CLI supports raw output, verbose metadata, and JSON. For paths emitted by
grep, pass `--literal-path` before the operands to preserve any line-like
suffix in the path. Documentation URLs and page IDs are valid targets.
Send an explicit heading or symbol as its own opaque query parameter, keeping
the original repository scheme, ref, page path and bounds. A target fragment
also works by itself. Reject blank selectors, controls and selector/fragment
conflicts before transport. Both content and metadata are needed to distinguish
binary, empty, bounded and whole reads and to present the served identity.
Read preserves section and exclusion reasons even for unfamiliar values.
Source reads select `metadata,content,resolution_details,indexing_estimates`.
A file request can return a pending problem instead of content, even for
plain CLI output. Site and page-only reads use the default groups. Preserve
symbol suggestions and explanations, and suppress the generic search action
when there are suggestions. For pending reads derive advice from the indexed
versions or refs and cap the suggested retry wait at 60 seconds. Never use
elapsed time as a remaining duration.

The paired comparison accepts omitted non-actionable identifiers on symbol
suggestions and pending read errors, and native hint wording supported by
the indexed choices. It requires the choices, timing, paths and actions.
Resolve comparisons require exact replay addresses and accept a missing
secondary canonical key on a matching address.
[Read field contract](https://github.com/githits-com/githits-cli/pull/608#field-contract)

### List

Register the shared `list` descriptor and deserialize calls as `ListInput`.
`prepare()` validates the exact target and path operands, source filters, page
size and the 0–210000 ms wait. Run `ListQuery::run()` with the host's `ListApi`
and text options. The tool sends a 30000 ms default wait on initial and
continuation calls. Repeat the same selection and pass `nextCursor` verbatim
to continue.

Paths-only output requests no optional groups. Annotated text and JSON select
aggregate indexing estimates and, for source inventories, resolution details.
Select guidance for source text with path operands and for all JSON output,
where a null hint is meaningful. JSON wins over CLI `--silent` and preserves
entry order, read and browse actions, singular and aggregate timing, and
requested and served identities. Text uses aggregate timing when available
and labels commit dates and release correspondence by snapshot. Retrying
another repository ref drops the prior cursor and retains selection filters.

Read, list, grep and search preserve the repository, requested ref and ordered
indexed and suggested alternatives supplied on lookup errors. Prefer suggested
corrections to indexed refs. The host replays the original CLI arguments or
identifies the matching MCP target fields. Changing refs drops the list or grep
cursor. Status lookups have no target operand to replace. For preparation failures, preserve the
optional package, repository URL, indexing ref, alternatives, hint and
duration independently. Use the total duration to choose the retry wait.
Never extract missing evidence from the error message.
[List field contract](https://github.com/githits-com/githits-cli/pull/611#public-api-field-contract)

### Search and search status

Deserialize arguments as `SearchInput` or `SearchStatusInput`, then call
`prepare()` with the host's CLI or MCP syntax. The prepared query issues one
request through `SearchApi` and returns a `SearchOutcome`. Its `json()`
projection preserves the difference between an initial response, a retained
result snapshot, and progress without any result. Only active sessions offer a
status action. Pass the output format and text options to `run()`. Start and
status select the same repository evidence, documentation previews, read
actions, locator details, source indexing status, resolution details and
aggregate progress estimates. The child groups select their parents.
Only JSON and colored text select the hit highlights group for title spans.
Matched source lines and documentation previews retain their own highlights
in every mode. Summary text cannot substitute for a preview.

`SearchOutcome::text()` uses the typed observation to render provenance,
coverage, preparation, semantic scopes, numbered source and preview text.
Highlight spans are zero-based, half-open extended grapheme ranges. Text
offers the first supplied read action in the caller's syntax. JSON carries
each supplied action as `followUp` in tool syntax. Keep target, path, selector
and bounds together. For file windows over 300 lines, tool follow-ups
center the MCP span on the matching evidence within the producer's range.
CLI text keeps the full range. Repository hits with indexed fields but no
matched source are labeled as candidates with an inspection window.

List and search base retry guidance on total estimated duration. Round the
longest upper bound plus ten seconds up to the next ten-second boundary,
with a 30-second floor for uncovered work and a 120-second cap. Elapsed
time is informational. A nonempty inventory estimate list signals pending work. Search lifecycle
comes from session status.

## CLI and authentication

The native host accepts `--no-color` anywhere before the `--` delimiter. OAuth
discovery, registration, code exchange and refresh handle HTTP 429 before
reading the body. Sign-in keeps the retry delay and skips generic credential
recovery. Guided setup defaults to continuing without sign-in while throttled.

The release build produces `target/release/githits`. Use `pkg info` for text,
`pkg info --json` for structured package output, `pkg deps` for a release's
dependency inventory, [`vulns`](advisory-lookup.md#native-command) for advisory IDs,
`pkg vulns` for direct and bundled advisory evidence,
`pkg changelog` for release history and publisher notes, `grep` for mixed-source
matching, `list` for inventory, `read` to follow an indexed file or page locator,
and `search` to discover code, symbols, and documentation across repeated
`--in` targets. `search-status` observes an active search using its returned
reference. Both native search commands accept waits from 0 to 210000 ms.
Use `code diff` to compare package versions or repository refs. Its default
patch view emits the primary diff on stdout and diagnostics on stderr. It
suppresses unsafe patch output while `--json` retains the returned evidence.
The MCP `code_diff` tool defaults to name-status inventory and bounds patch
previews in text. Both surfaces preserve the failed side in recovery actions.
`mcp start` serves `quick_start`, `pkg_info`, `pkg_deps`, `pkg_vulns`,
`pkg_changelog`, `grep`, `read`, `list`, `search`, `search_status` and
`code_diff` over stdio. Native search uses the shared wait bounds and
the public API's signed 32-bit offset maximum.
Use a positional package spec or up to 30 repeated `--package` flags in
the CLI, and `target` or `targets` in MCP. The native host sends one
`POST /v1/packages/batch` for the array form with fields per target and
validates result indexes and count. Single targets use GET. Both preserve
optional facet failures alongside available data, including the code, message
and retryability when supplied. JSON has one `results` entry for
each input position, including duplicates and lookup errors. Batch text numbers
the positions and reports how many resolved. The CLI exits with status 1 when
any lookup fails or a facet is rate limited. MCP returns a tool error if every
lookup fails.
The public API URL defaults to `https://api.githits.dev`.
`GITHITS_ENV=dev` selects `https://api-dev.githits.dev`, and
`GITHITS_PUBLIC_API_URL` overrides either preset and accepts HTTPS and HTTP
loopback URLs. `GITHITS_MCP_URL` changes the credential namespace.

### Native auth storage

The binary first uses `GITHITS_API_TOKEN` when set. Otherwise it reads the
existing TypeScript CLI credential in that MCP URL's namespace. Use
`target/release/githits login` to sign in through the browser and save a session,
or set `GITHITS_ENV=dev` with that command to sign in to development. The native
host owns the storage adapter and refresh lifecycle. `GITHITS_AUTH_STORAGE`
takes precedence over `[auth].storage` in `config.toml`. Storage diagnostics
identify the setting without quoting its value. Syntax errors report the
settings path and available one-based TOML location, omitting parser messages.
Invalid UTF-8 has its own recovery message. Only a missing canonical file
permits legacy lookup on macOS. With no override, an absent file or an
absent or blank storage setting selects the keychain.

Keychain mode uses
macOS Keychain, Windows Credential Manager, or Linux Secret Service by
default. A locally rebuilt macOS binary may prompt for Keychain access. On
Windows, the host reads and writes the TypeScript chunk format and removes
retired chunks after replacing or clearing a record. Windows sign-in reads both
old sentinels before replacing either record. A timeout leaves the pair
intact. Token rotation still saves the new credential on a sentinel timeout
because the previous refresh token has already been spent.
Linux file-mode logout leaves duplicate Secret Service entries untouched
and names the affected records and server for manual removal.
For the shared auth lock, macOS reads its own start time through `sysinfo`
at the same whole-second precision as TypeScript's `ps` lookup. It uses
`ps` if that lookup fails and for other processes, including setuid
programs whose start time may be hidden from the native lookup.
An unavailable start time or a repeated local time during a daylight saving
transition cannot prove PID reuse. Other Unix systems still use `ps`.

The native host checks the Windows process handle's termination signal
without blocking. An exited
owner can still appear in a process snapshot. For a live process, the same
handle provides the creation timestamp at the same precision and in the same
UTC format as TypeScript's PowerShell lookup. An inconclusive probe leaves
the lock intact.

On Linux, the Rust Secret Service client uses the session D-Bus service and
the existing `githits` service and username attributes. It preserves the
default collection and updates existing items in place. The host can fall
back to the kernel keyring when it cannot connect to Secret Service. A failed
or refused item unlock after connection remains a storage error. D-Bus method
replies have a two-second deadline. An interactive unlock prompt waits for the
user. The native executable builds and runs without the system C libdbus library.
Desktop Secret Service access still requires a running provider.

File mode uses the canonical `auth/auth.json` under the platform configuration
directory in [Configuration](config.md). It checks legacy TypeScript
locations and prefers the newest creation time or the canonical entry when
timestamps are ambiguous. Native auth refreshes an expired session when its
client registration and refresh token are usable. See [Storage](auth.md#storage)
for file locations and [Rust host compatibility](auth.md#rust-host-compatibility)
for interoperability.

The Linux Rust CI job runs `scripts/linux-keychain-smoke.sh` with the release
CLI and its test binary. The wrapper starts an unlocked disposable
Secret Service on a private session bus. The native CLI reads a TypeScript
fixture, refreshes it against loopback OAuth, and logs out after TypeScript
checks the rotated record. A Rust test also creates a native item for
the TypeScript reader. The Windows Test job runs the same fixture in its
disposable runner's Credential Manager and checks replacement across the chunk
limit in both directions. The no-libdbus check inspects the Linux release ELF
and runs help, version and a loopback API request in a pinned stock image.

## Native setup status

The CLI host resolves the shared init catalog and checks each available
agent before choosing an MCP transport. The file classifier reads JSONC,
TOML and YAML without editing them. Command checks use a temporary working
directory for Codex user scope and the discovered Pi executable for the
adapter check. Probe output and config contents stay out of reported status.
Claude Desktop reports a manual directory action and tracks legacy config
separately. Project support is checked after availability.

Explicit profiles inspect the requested route. Preserve mode begins with
the local-first route. For a stdio mismatch it checks the hosted
alternative. Select hosted when already configured or when a single
matching file key differs only in case and its full value equals the
hosted shape. In the latter case the status stays noncanonical until
the editor repairs the key. A disabled entry or failed probe on that
second check takes precedence over the original mismatch. Repeated JSON
keys block setup. Distinct case variants block preserve mode. Codex user
setup checks TOML for competing names after an exact local lookup and
for a possible key repair on a clean miss. Both Codex and Amazon Q
replace a single valid local-target alias through their existing file
editors to avoid a second server. A disabled or malformed alias blocks
the add even if the exact name was absent. Codex ignores unrelated errors
from that extra check. The shared host comparison
exercises both scopes and all three modes against the TypeScript factories.

The native init executor orders command and file changes. It builds
the preview and change list from the same steps. Gemini CLI removes the
legacy extension before setup in either profile. Claude Code user setup
reuses an enabled plugin serving hosted GitHits MCP (`claude plugin list
--json`) unless `--local` is explicit, and neither host removes plugins. Claude
checks the user entry again immediately before removal. For either host,
the user file probe records a single exact hosted alias by name and
shape. The executor checks it after legacy cleanup, removes it by name
and confirms absence before adding the canonical entry. Only the host
commands change these user files. Staged recovery pins the transport
when the old entry is gone. Local Codex and
Amazon Q use their CLI commands, including the detected Q alias. Hosted
Codex and Q write user files. Project setup writes project files. User
removal always uses the local catalog definitions. Its discovery and
verification scans skip setup-only checks for aliases and competing names.
Project removal walks
the catalog without discovery, deduplicating by path, server map and
case-insensitive server name so Pi and Claude Code share one removal.
It also checks `.pi/mcp.json`, used by Pi's built-in MCP client.

Pi lists user packages before project packages. Only project setup may
count either section as evidence of installation. A warning about a
required scope without a positive list entry leaves the check inconclusive.
User checks ignore project settings diagnostics. Setup checks
the adapter again and installs only on confirmed absence before editing
the file. An unsuccessful list without an adapter match cannot establish
absence. With the adapter absent, a Pi version that has a built-in MCP
client skips the package and `Scan::pi_native` selects its file route.
Removal in either scope edits only the MCP file, never runs Pi and leaves
the adapter installed.

Failed setup checks and disabled entries block installation. File removal
checks key presence independently of the entry's validity. A failed step
preserves earlier changes and stops the sequence. Legacy CLI cleanup
failures after a successful removal become warnings. File-only removal
relies on the transaction's persisted check. A fresh scan verifies
successful and unchanged setup and user CLI removal.
The executor returns the observed state on a verification failure so the
caller can explain the result without losing completed steps.

### Native setup file changes

The CLI host's `init::config` owns the file transaction. It accepts a
resolved file route or the file step of a composite. It refuses to install
legacy Claude Desktop files. Read the current file as strict UTF-8 before
classifying it, including on reruns. If decoding fails during removal,
a lossy view may confirm the absence of a GitHits entry. Never use that
view to produce an edit. Never report file contents in errors.
Equivalent setup and absent removal leave the file alone. Setup rejects
failed probes and disabled entries. Explicit removal requires a valid
document and server map but can delete a disabled or malformed GitHits entry.

For JSON and JSONC the editor applies the [same insertion and removal
rules](init-guidance-and-expanded-agent-support.md#json-and-jsonc-configuration-edits)
to source ranges from `jsonc-parser`. Only missing or whitespace-only
files start with a fresh document. Reparse and compare the entire intended
object before writing, then verify the persisted entry with the classifier.
A verification failure retains the change already made.

For Codex TOML, `init::config::toml_edit` uses `toml_parser` event spans
to distinguish table headers, dotted keys and inline members from strings
and comments. Delete matching statements and descendants, retaining trailing
comments. Replace the first matching inline member in place and remove its
variants. For ordinary tables append the canonical server table using the
original newline style. Removal keeps an empty server table if the last entry
was removed.
For Hermes YAML, `init::config::yaml_edit` maps character positions from
`granit-parser` events to byte offsets in the original UTF-8 text. It edits
block and flow mappings in place, preserving indentation, line endings and
comments outside the changed entries. Removal keeps an empty mapping when
the last server disappears. Discovery treats a null or comment-only document
as empty, while file edits require a mapping. A null server section in a
mapping fails discovery but counts as absent for direct file edits. All
formats share the semantic checks and file transaction.

Follow existing symlinks to their targets. A dangling file or ancestor
link blocks creation and carries both paths for the caller. Missing targets
are already absent for removal. A same-directory temporary file preserves
Unix permission bits on replacement and uses 0600 for new files. The
rename is atomic for one file. It provides no coordination across writers.

Native `githits init --detect-agents` reports ordered MCP and guidance
status for user or project scope. `--json` includes the installable and
actionable IDs, manual and authentication steps, and the staged command
for the selected profile. The command never initiates login or writes
agent configuration. Plain non-interactive init gives staged instructions.
Unattended `--yes` fails before discovery. Set `GITHITS_INIT_TRACE=1` for
timings, exit codes, timeouts and file status on stderr. Trace events omit
probe output and file contents.

Native `init --install-agents <ids>` shares detection's scan. It validates
the whole list before writing, runs automatic targets in request order,
then reports manual handoffs. The init module combines the MCP and guidance
executors' results for text and JSON, retaining changes on partial failure.
Guidance defaults on and can repair configured targets. Staged setup never
starts a browser. Even with `--skip-login`, usable local MCP changes cause
a status check through the auth module, which may refresh a stored session.
Local inspection validates the environment selector and uses the same
override checks as requests. An invalid override returns `not_checked`
with a reason and no login command. The refresh path owns proxy and
endpoint validation. An unsaved refresh requires `login --force` so
the next process can use a saved session. If only hosted changes succeed,
the hosts handle sign-in. When only Grok Build (Cursor) succeeds, the JSON
result includes desktop and terminal sign-in steps and legacy CLI commands.
A partial failure exits with status 1.

With terminal stdin and stdout, native `init --yes` (or `-y`) selects
detected targets from the same scan. The terminal flow owns selection,
review, sign-in ordering and next steps. It passes the selected changes
to the same MCP and guidance executors as staged install. Unsupported
project targets are listed and skipped. A disabled or unreadable target
produces a scoped failure. Claude Desktop gets a manual directory handoff.
An unchanged target can still need guidance. When nothing needs work,
setup reports already configured targets without checking sign-in.

Guided `init` asks for the profile first, defaulting to hosted MCP.
Explicit profile and project flags bypass those questions. The terminal
controller uses the same scan for the picker, review and installation.
Disabled or unreadable tools can be selected explicitly. Unselected tools
stay out of the review and sign-in instructions. Direct CLI skills check
availability without reading MCP configuration. The guidance plan supplies
the file list for review and verifies both skills and their references.
A verification-only review never grants permission to write.

The auth module checks local sign-in before setup writes for actionable
local MCP changes and direct CLI skills, including repeat skill installs.
`--skip-login` suppresses both local and hosted sign-in. Only auth sees the
session and can start the existing browser flow. Guided setup requires
consent and offers retries before changing agent files. A service configuration error or early keychain read timeout
stops setup. Invalid storage settings, ordinary login failures and a
failure saving a completed login allow installation to proceed. Setup
reports whether the next process can use the sign-in, including a
refresh held only in memory.

The CLI's `prompt` module provides select, multi-select and confirmation
for guided setup and removal. Command handlers own the options, defaults,
consent and cancellation messages. Check `terminal::can_prompt()` only for
paths that need keyboard input. Windows input must accept console events.
Await one prompt at a time. Each question discards pending input just
before its first frame so an earlier Enter cannot grant consent. Redraws
keep input queued within the question. A confirmation parses the whole
trimmed answer on Enter. It accepts `y`, `yes`, `n` and `no` regardless of
case. Backspace removes one character, Ctrl-W or Alt-Backspace
(ESC DEL) deletes the previous word and Ctrl-U clears the answer.
An empty answer uses the default. Other answers leave the question
open with one correction hint. In selectors, arrows and j/k move the
focus. In multi-select, Space toggles a choice, a toggles all and i
inverts the selection. Only Enter submits.
Escape, Ctrl-D and EOF return `Ok(None)`,
distinct from a negative answer or an empty selection. Ctrl-C returns
`ErrorKind::Interrupted` after cleanup. Callers preserve the interrupt
status (SIGINT on POSIX, 130 on Windows). Selection indices refer to the
original list and exclude disabled rows. Each question runs on a blocking
thread so the runtime can continue the update check. The prompt screen
keeps Ctrl-C in key mode between reads, including during redraws, until
the cursor is visible again. On Unix it disables canonical input, echo and
terminal signals. On Windows it disables processed input. Both restore
the original mode when the question ends. On Unix the reader
temporarily masks SIGCHLD so the exit of a background process cannot be
mistaken for a cancellation. A split escape sequence can be read as Escape.
The caller must await the prompt through cleanup before handing off the
terminal to another process.

The native `init::host_auth` adapter implements the
[guided hosted sign-in contract](init-setup-output.md#guided-hosted-sign-in)
with an asynchronous chooser. Guided setup checks eligible hosts after
the summary and asks before running each displayed command. The public `--yes` and staged routes use manual
instructions and never invoke its checks. Setup owns the eligible host list,
the capability and status probes and the order of login commands. The
agent owns its credentials. Only the interactive child inherits the terminal.
The adapter restores terminal modes after each command and leaves the
borrowed Windows stdin handle open. Tokio keeps Ctrl-C handling installed
after the first foreground command. The child determines cancellation during
that command, and a new interrupt cancels a recheck. Subsequent input must
handle interruption explicitly. Confirmed connections are removed
from the remaining instructions. A fully confirmed hosted-only selection can report sign-in
complete for the checked tools.

Both hosts read the marker, block, instruction destinations and historical
skill roots from `crates/githits/data/init-guidance.json`. Active roots and
the MCP checksum verifier are shared with installed skill upkeep. Both
use the packaged skill bytes. Git checks out the Markdown sources and
their Claude plugin copies with LF endings on every platform so native
checksums match the published skills. Detection
checks only the MCP skill for a hosted profile and all packaged skills and
references for a local profile. Neither check enrolls or refreshes files.

Native init guidance owns the ordered union of selected targets. Explicit
enrollment can replace an unmanaged copy. It uses the startup updater's
marker format and checksum without changing the startup policy. Direct CLI
skills include only code and package with their references. Verify active
files before deleting historical Cline and Junie skills. For removal and
protection consider every skill regardless of profile. Remove references
before the entrypoint and prune only empty directories. Unlink a selected
skill file or skill directory link itself, including a Windows junction.
Protect retained paths and resolved destinations, including historical
paths that run through a shared parent folder.

Instruction edits use the same atomic replacement as configuration edits.
Keep valid links, refuse dangling destinations on write and preserve a
linked instruction file even when removal leaves it empty. Keep empty
targets of all catalogued instruction links in the same scope, even when
the linking agent was omitted. A reference-only repair or removal reports
the changed reference. Full installs report the entrypoint once. Use strict
UTF-8 for setup. Removal may establish absence from a lossy read but must
never write those decoded bytes. Match whole marker lines with LF or CRLF.
A standalone marker is reserved even inside a code fence.
Insert before a single orphan marker. With exactly three markers an older
installer may have appended a complete block after an orphan. Prefer
the last pair only if its body is a shipped block and the first is not;
compare bodies with LF endings. Otherwise use the first pair. When changing
a canonical block, add the SHA-256 of the outgoing UTF-8 body without marker
lines or a final newline to `historicalBlockHashes` (MCP) or
`historicalCliBlockHashes` (CLI) in the shared guidance data. Preserve unrelated
bytes. On removal drop at most one preceding blank separator at EOF or
before another blank line. Keep the paragraph break before following text.

### Uninstall

Both `uninstall` and `init uninstall` use the same removal coordinator. It
rejects setup flags before discovery, inspects project files without probing
tools, and runs user removals through the same file and command transactions
as setup. Keep the [guidance protection rules](init-guidance-and-expanded-agent-support.md)
independent of how consent is collected. Without `--yes`, a terminal offers user
or project scope unless `--project` already chose the latter. The shared
prompt layer collects the tool selection or a single default-no project
confirmation before any writes. If a selected and a retained tool share
the same entry in one physical config file, reject the selection before
running any removal. Selecting both tools authorizes the shared change.
Project removal rejects the home directory and any project entry that
resolves to the same entry in user config, even with `--yes`. When cleanup
would change user guidance through links in either direction, preserve the
guidance and name the linked file or folder. A project-only skill file or
skill directory link can still be unlinked without editing its destination.
Independent project cleanup still proceeds.
Interactive retries omit `--yes`. When the last MCP entry was removed,
a new uninstall could clean guidance for every tool. For every guidance failure
after a picker selection, show how to clean the affected file by hand,
even if no other tool was detected. Keep
`--keep-guidance` on any remaining config retry. Redirected sessions
without `--yes` give instructions instead of accepting consent.

## Release profiles

The workspace release profile optimizes for size and strips symbols from
native builds. Keep panic unwinding so terminal and lock cleanup still runs.
Use this profile for local release builds and ordinary CI.
For local profiling that needs symbols, set `CARGO_PROFILE_RELEASE_STRIP=none`.

Native previews, npm rehearsals and release packages use `--profile packaged`
for distributed executables. This profile inherits release settings and adds
fat link-time optimization and one codegen unit to reduce download size.
Collect the executable from `target/<triple>/packaged/`. The standalone
preview and npm rehearsal run [distribution checks](native-distribution.md)
on those bytes and use the test profile for their Rust test harnesses.

## Local checks

With Bun and workspace dependencies installed, run
`cargo test --locked --workspace --bin githits compare_init_hosts -- --ignored`
to compare discovery, command execution, guidance changes and JSON, JSONC,
TOML and YAML file edits against TypeScript. The
command comparisons launch both implementations with separate temporary
homes and stub-only agent paths. They check argument order, Windows shell
quoting, file contents, verification, warnings and repeated operations.

After `bun run build` and the release build, run
`python3 scripts/cli-smoke-setup.py target/release/githits` from the repository
root. It compares setup output, exit codes, agent detection and stdio
discovery in isolated homes and projects. Detection cases also compare
the files before and after each invocation. Uninstall comparisons check
both spellings, setup-option rejection, ordered tool calls, failure recovery
and the resulting file bytes and links.
On Windows pass `target/release/githits.exe` for the redirected cases. Unix
pseudo-terminals additionally cover terminal help and mixed input/output.

Both suites run independent cases in parallel because nearly all their time
goes to starting the TypeScript CLI. Give each new case its own temporary home
and add it to the case list rather than to a sequential loop.
`scripts/parallel_cases.py` owns the shared limit for the Python suites.

The Rust toolchain file pins the compiler and installs rustfmt and Clippy.
Install `cargo-nextest` and `cargo-deny` to run the same checks as CI.
The prompt tests use Python 3.8 or later (`python3` on Unix, `python` on Windows)
to drive a pseudoterminal using only the standard library.

```sh
cargo build --locked --workspace --release
cargo fmt --all --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo nextest run --locked --workspace
cargo deny --locked check
```

The native smoke subsets use the same runners as the TypeScript CLI and MCP.
Build the TypeScript CLI with `bun run build` before comparing both implementations.
Paired smoke compares the matching `tools/list` entries and exact guide in
isolated subprocesses. Run the same paired command with
`--mode unauthenticated` to check registration and auth handling without
live credentials.

```sh
bun run smoke:cli -- --case pkg_info --cli-bin target/release/githits
bun run smoke:mcp -- --case pkg_info --cli-bin target/release/githits
bun run smoke:cli -- --case pkg_info --cli-bin target/release/githits --compare-cli-entry dist/cli.js
bun run smoke:cli -- --case grep --cli-bin target/release/githits --compare-cli-entry dist/cli.js
bun run smoke:mcp -- --case grep --cli-bin target/release/githits
bun run smoke:cli -- --case read --cli-bin target/release/githits --compare-cli-entry dist/cli.js
bun run smoke:mcp -- --case read --cli-bin target/release/githits
bun run smoke:cli -- --case list --cli-bin target/release/githits --compare-cli-entry dist/cli.js
bun run smoke:cli -- --case search --cli-bin target/release/githits --compare-cli-entry dist/cli.js
bun run smoke:cli -- --case pkg_vulns --cli-bin target/release/githits --compare-cli-entry dist/cli.js
bun run smoke:cli -- --case pkg_changelog --cli-bin target/release/githits --compare-cli-entry dist/cli.js
```

The subset checks unauthenticated handling using an isolated config and uses
the current login for live calls. Comparison pins single-target and batch
release inputs, disables color, and compares CLI and MCP text and JSON at the
pipe's default width. It reports known public API differences separately and
normalizes counts and refresh dates that can change between requests.
The grep subset tests repository and hosted-documentation matching and
continuation. The native read subsets replay the emitted repository and hosted
page locators and check that the returned ranges are preserved.
The list subset compares package, repository and hosted-documentation inventory,
replays a continuation cursor, and opens returned file and page actions through
both native read surfaces.
The search subset compares pinned package code, repository symbols and mixed
package and hosted documentation in CLI and MCP text and JSON. It also checks
pagination, an empty result, and status polling when indexing returns a retained
reference.

## CI

The `Rust` job and the Windows `Test` job in `.github/workflows/ci.yml` run on
Avrea runners. TypeScript-only jobs stay on GitHub runners.

- sccache stores compiler output in Avrea's cache, shared by all branches of
  this repository. The runner presets the storage, so the workflow only
  installs sccache and sets `RUSTC_WRAPPER`.
- `rust-cache` restores Cargo downloads and built dependencies. Only `main`
  saves it. A cache saved by a pull request is invisible to other pull
  requests and pushes useful entries out.
- Build test binaries with the `test` profile and `--workspace`, so later steps
  reuse what nextest built. Use the packaged profile for distribution workflows.

Anyone whose pull request runs can write to the sccache storage. Workflows that
publish or attest native binaries must therefore compile without it.

## Generated examples

`githits example` and the stateful MCP tool `get_example` submit one public
example request. `githits-api` owns the request deadline and preserves the
saved solution ID and search completeness. `githits-tools` projects the stable
JSON envelope, the MCP Markdown trailer and the CLI Markdown with terminal
controls removed. It keeps generated line breaks, indentation and citation URLs.
Hosts own credentials and output framing. Embedders can inject `ExampleApi`
and use `ExampleInput::run` without an MCP dependency.

Example generation can consume credits and save a result, even when delivery
fails. A failure during connection setup precedes submission and returns a
retryable `NETWORK` error. When a submitted example request times out,
the CLI points to Agent sessions in the selected web app and tells users
to allow 5-10 minutes for the example to appear before running again.
MCP tells the agent to avoid automatic resubmission
and ask the user to check Agent sessions in the same app. It also says the
example can take 5-10 minutes to appear. Both JSON envelopes mark the example
timeout as non-retryable. An OAuth client deadline or HTTP 504 from the token
exchange reports a retryable `TIMEOUT` before an example request can be
accepted. In Rust, refresh connection failures report retryable `NETWORK`,
including after a bearer rejection. Local OAuth deadlines include
`details.timeoutMs`. HTTP 504 during discovery or exchange reports `TIMEOUT`
without a local duration. OAuth throttling reports
`RATE_LIMITED` with any Retry-After delay. A local credential storage failure
before the exchange during that refresh reports `UNKNOWN` with the storage
message. A failed save of rotated tokens does not fail the request: it
continues with the new token and the host reports once that the sign-in could
not be saved. A failed credential exchange that
does not yield a transport, keychain, storage or rate-limit error keeps the
original authentication or terms rejection. A
failed refresh never triggers a second example POST. The Rust hosts also direct
users to Agent sessions for other failures where the example may have been
saved. `--explain` exits before sending a request while the public API lacks that
option. Generated Markdown can include source URLs and host-specific read
actions. Preserve the supplied commands or tool calls along with their paths
and line ranges. Live stage updates and language suggestions are unavailable
from the public route. Provider reauthentication
keeps the recovery status and uses GitHits app guidance because the public
route omits the provider URL. Public success requires a canonical saved footer
and a valid evidence status. The native tool uses the returned `solution_id`
without scanning earlier Markdown links for an ID. The TypeScript hosts read
the saved footer on their Markdown-only route and use the same timeout guidance
for each surface.

The native smoke subset defaults to a loopback fixture. Run
`bun run smoke:cli -- --case get_example --cli-bin target/release/githits --compare-cli-entry dist/cli.js`
for exact CLI and MCP text/JSON comparison with zero live generations. Adding
`--mode live` is an explicit opt-in to stateful calls. It submits one generation
per host and surface, up to four per environment with a TypeScript baseline.
Separate generations can produce different Markdown and saved IDs, so live
smoke checks the output envelope, citation links and saved identity coherence.
