# Package Upgrade Review

## Purpose and ownership

CLI `pkg upgrade-review` and package-owned MCP `pkg_upgrade_review` compare
current and target package versions. They report vulnerabilities, release-note
statements, target deprecation metadata, peers, dependency changes and missing
evidence. Semver alone does not establish compatibility.

The backend owns parsing, source order, restatement suppression, classification,
ambiguity policy and whole-range counters. Core owns GraphQL projections,
validation and complete collection. MCP shared modules own request normalization,
JSON normalization and presentation. CLI commands and MCP handlers adapt host
inputs; both use the same formatter with color and width as inputs.

- `src/commands/pkg/upgrade-review.ts`: CLI addressing and flags.
- `packages/mcp/src/tools/package-upgrade-review.ts`: MCP arguments and handler.
- `packages/mcp/src/shared/package-upgrade-review-request.ts`: shared validation
  and evidence selection; `changelog-changes.ts` also serves standalone changelog.
- `packages/core-internal/src/services/package-intelligence-service.ts`: aggregate
  query, statement projection/protocol validation and collection.
- `packages/mcp/src/shared/package-upgrade-review-response.ts`: upgrade envelope
  and formatter. `package-changelog-response.ts` supplies the shared statement
  normalization and version/source bullet renderer.

The hosted MCP transport lives in `remote-mcp`, outside this repository. Its
behavior changes only after adopting a released `@githits/mcp` and deploying it.

## Release support

Each review requests `lifecycle.current` and `lifecycle.target`
alongside the reviewed versions. No
additional package lookup is needed. A fresh end-of-life status, dated or undated,
triggers one warning naming the affected side or both. Text includes the
other side for comparison, even if unconfirmed. Only known end dates are printed.
Compact text shares a common source and dates stale observations. Stale reports and disputes remain qualified.
Supported and unmapped pairs stay quiet in compact text.
A mapped line with an explicit `SCHEDULE_UNAVAILABLE` gap identifies the
unavailable schedule and its source without asserting an end date. Missing
registry deprecation metadata alone produces no notice. A verbose batch prints
each notice once in the detailed review.

JSON keeps `reviews[].lifecycle.current` and `reviews[].lifecycle.target`
when evidence exists. Each side uses the [same lifecycle fields](package-vulnerability-assessments.md#selected-release-lifecycle)
as a vulnerability report. A missing side has no implied status. Keep
nullable support dates, evidence gaps, independent advisory counts and legacy
deprecation fields. Matching registry notices are grouped in text, separate
from upstream support. Registry withdrawal is a lookup or unknown-evidence
reason and does not establish a security removal. Lifecycle does not affect
review order or exit status.

## Inputs and defaults

Single-package CLI forms:

```bash
githits pkg upgrade-review npm:express@5.0.0..5.2.1
githits pkg upgrade-review npm:express@5.0.0 --to 5.2.1
githits pkg upgrade-review npm:express@5.0.0 --to npm:express@5.2.1
githits pkg upgrade-review npm:express@5.0.0..5.2.1 --changes actionable
githits pkg upgrade-review npm:express@5.0.0..5.2.1 --changes all --json
```

Batch CLI uses repeatable `--package <registry>:<name>@<current>..<target>`.
MCP accepts one of three forms: a single-package `target`, either unversioned
with `from` and `to` (the `code_diff` vocabulary) or a range such as
`npm:zod@4.3.6..4.4.3` (the `pkg_changelog` vocabulary); `registry`, `package_name`,
`current_version`, `target_version`; or `packages[]` containing those fields.
The forms are mutually exclusive, and blank batch rows do not count as a batch.
The shared builder removes blank batch rows and rejects more than 30 upgrades
before any service call. A version-not-found retry action rewrites the failing
`from` or `to` for the unversioned target form, and the range for the range
form. Go versions accept either spelling and
normalize to canonical lowercase `v`; other registries reject tag-style `v`
except Swift.

A qualified `--to` uses the same registry (including its aliases) and package
name spelling as the source. The CLI passes the extracted version to the
review request. Input that names another package fails before the review call.
MCP version fields and the endpoints within CLI ranges take bare versions.

Ranges exclude the current version and include the target. A positional range
already supplies its target, so `--to` with that form is invalid. `->`, empty
range sides and repeated/adjacent delimiters get local grammar errors. Only the
version suffix after the final version-separating `@` is parsed as a range.

### Version selectors

Either version can be an exact release, `latest`, a short version such as `5`
or `0.9`, or a wildcard such as `5.x`, `5.*` or `*`. The client passes them
through and the backend resolves them. An exact release wins over a prefix, so
PyPI `django` `5.0` means the release 5.0. Semver ranges, dist-tags other than
`latest` and uppercase `LATEST` do not resolve.

`currentVersion` and `targetVersion` echo the request. `currentResolvedVersion`
and `targetResolvedVersion` name the releases the backend used. Both are
nullable, and JSON omits a null one. Text names the resolved release and adds
the request when the two differ, as in
`npm:express 4.17.1 -> 5.1.0 (requested 5.1) (major)`. Without a resolved
release it shows the request. The comparison is literal, so an exact request in
another spelling is annotated too: `django` `4.2.0` is published as `4.2`, and
the header reads `4.2 (requested 4.2.0)`. Follow-up commands use the resolved release so
they address what was reviewed.

The native client selects `resolved_versions` from the public REST API in every
mode and follows the same rules for each side.

### Entries that were not reviewed

An entry that cannot be resolved does not fail the batch. The formatter detects
it by missing evidence: the backend explained a gap and returned no advisory,
bundled component, dependency, compatibility, migration guide or changelog
evidence. Any one of them makes it a partial review, shown in full. A null resolved version is not
the test, because a release without registry metadata can still get a
vulnerability review. Text prints `Not reviewed:` with the backend's reasons
instead of zero counts, and keeps any lifecycle warning. Detailed batches count
these entries in the summary line. JSON keeps the full row and `unknownDetails`.

Transitive security defaults on; `--no-transitive-security` or
`skip_transitive_security: true` disables it. Dependency issue analysis defaults
off; `--dependency-issues` / `include_dependency_issues: true` selects it.
`--min-severity` / `min_severity` accepts low, medium, high or critical; low is
unfiltered, while the other values map to CVSS 4, 7 and 9.
For active filters, label direct and transitive counts as matches. Identify
the current or target release when only one side has no matches, and preserve
an explicit affected status even at zero matches. Incomplete dependency
checks qualify zeroes as no confirmed matches. Explain how to include
lower ratings and unrated findings. Compact JSON reports the threshold under
`checks.minSeverity` and verbose JSON echoes active thresholds under
`filter.minSeverity`. A target advisory with only a severity label ranks at
the lower bound of its band without adding a numeric score to text or JSON.

### Statement filters

CLI `--changes <view>` and MCP `changes` share these meanings:

| Selection | Backend selection | Evidence shown |
| --- | --- | --- |
| Omitted or blank: `focused` | FOCUSED | Action, knowledge, oversize and unassessed statements |
| `actionable` | ACTIONABLE | Includes uncertain action labels |
| `important` | IMPORTANT | Action and knowledge labels, including uncertain ones |
| `all` | ALL | Every parsed statement, including no impact and null classification |

Input is trimmed and lowercased; invalid values fail locally. `focused` is
output metadata, not an accepted explicit filter. Standalone `pkg changelog`
continues to default to `all`; the explicit filter meanings are identical.
The backend excludes only `NO_IMPACT` in focused mode. Both null classifications
(unassessed) and oversized `UNCLASSIFIED` statements remain visible. Actionable
and important include only their named tiers. Coverage always spans the range.

Filters affect matching totals, previews and detailed quotes. Whole-range security, classification counters
and batch ranking do not change. Detailed text always names the effective
selection and its exclusions. JSON always includes `statements.selection`, even
for an implicit default, and echoes only an explicitly supplied filter in the
top-level `filter.changes`.

## Compact JSON for triage

Text and JSON default to a summary. For automation that reads statement
items, raw dependency changes, advisory lists, aliases or provenance, keep
the same input and filters and request the detailed view explicitly.

```sh
githits pkg upgrade-review npm:express@3.21.2..4.21.2 --json
githits pkg upgrade-review npm:express@3.21.2..4.21.2 --verbose --json
```

MCP callers use `format: "json", verbose: true` for the second form.
Check `view === "summary"` before reading the compact shape. Older servers
and detailed results omit this field. CLI and local MCP use the same
projection. The hosted service must adopt the updated package and smoke
checks before its defaults change. Split large verbose requests or use CLI
JSON when a full MCP report would exceed client transport limits.

The compact envelope has `summary`, optional `filter`, ordered `reviews`
(including duplicates) and effective `checks` with `transitiveSecurity`,
`dependencyIssues` and `minSeverity`. Each review keeps package identity,
both versions, delta, lifecycle by side, available migration guides and
structured `unknownDetails`. Only older injected providers without structured
warnings retain their `unknowns` strings. Missing values differ from measured zeroes.

- `security.current` and `security.target` carry counts and assessment status.
  `addedCount`, `fixedCount` and `notAddressedCount` count direct deltas.
  Up to two confirmed `targetExamples` include reported fixes and links.
  Each example can include `summary`, the advisory title shown beneath its
  ID in compact text. Both runtimes normalize whitespace, remove terminal
  controls and omit empty or placeholder titles. Titles longer than 140
  Unicode code points end in `...` within that limit. Verbose preserves
  the original summary. Compact GraphQL requests summaries only on target
  advisories because the client ranks those rows before choosing two.
  Compact text also selects target advisory reasons to explain reported fix
  disagreements. Compact JSON omits them.
  Transitive totals count packages. The three groups can overlap.
  An incomplete advisory check or unresolved dependency graph adds `coverageIncomplete: true` to
  `security.current`, `security.target` or `security.transitive`, including
  when the affected count is zero. Absence of the flag makes no completeness
  guarantee. Read assessment status, unknown counts and `unknownDetails`
  together. Advisory IDs mentioned only in prose stay in the producer message.
- `changelog.statements` holds `selection`, `matchingCount` and `totalCount`.
  Single pairs add `changeExamples` and `omittedCount`. Whole-range
  `riskCoverage` and analysis notices remain separate. Summary notices group
  equal kinds and messages. Compact JSON also groups by generation reason.
  `count`, `version` and `lastVersion` describe the
  affected releases in source order. A retry addresses the target when affected
  or the first affected release otherwise. Verbose preserves each notice.
- `dependencyChanges.direct` counts added, changed and removed dependencies.
  `compatibility` keeps up to ten peer constraint strings, the total, omitted
  and note counts. Requested dependency issues retain totals and counts by
  introduced category.

The optional service method `packageUpgradeSummary` returns the reduced
wire facts. Existing injected providers with only `packageUpgradeReview`
receive a single detailed call and use the same summary projector.
Service errors never trigger a second request.

## Backend operation and projections

Use `packageUpgradeReview` directly. Never compose package summary,
vulnerability, changelog or dependency calls as a fallback. Missing fields,
schema/deployment skew and resolver errors use normal package-intelligence
protocol/error handling.

One request covers the ordered batch of 1 to 30 upgrades, including duplicates.
Detailed views select `changelog.evidence(selection: $selection)` with one
explicit `UpgradeEvidenceSelection!` for every review. Core aliases the result
to `statements` to preserve the service and host envelopes. It requests
`totalCount`, `matchingCount`, per-release `coverage` and typed `items` using
ordinary GraphQL field selection. There is no page limit or continuation.
`changelogLimit: 20` bounds ordinary entries only. `changelog.riskCoverage`
and review-level `migrationGuides` are independent of evidence selection.

| Host view | Selected changelog evidence |
| --- | --- |
| Compact batches | Selected totals and release coverage, no item or entry arrays |
| Compact single / verbose text | Bounded statements, context, classification tier/kind/ambiguity, full assessment coverage and entry locator metadata |
| Verbose JSON | All matching items with uncut statement/context text, source positions, confidence and per-item model/formulation; ordinary entry bodies and metadata retained |

Text does not fetch `fullText`, confidence, model or formulation. It omits
ordinary note bodies and duplicate sampled previews.
Optional transitive security and dependency issues retain their existing request
controls. Complexity counts directives conservatively; runtime omission does not
prove a lower admission cost.

## Completeness and consistency

Standalone changelog and upgrade review share statement fields, validation,
normalization and source ordering. Only standalone changelog uses page progress
and tolerates arriving labels between unfiltered pages.

Core validates selected JSON fields, counts, coverage membership and ordered
positions against the complete range, independently of sampled entries.
Filtered positions may have gaps. All mode requires contiguous positions per
version. Original `sourcePosition` may have gaps after suppression.
Selected tier and ambiguity counts must agree with whole-range counters.
Focused and all also reconcile assessment counts per release. Each omitted
focused position must correspond to an assessed no-impact statement.
Missing or inconsistent evidence fails validation. Compact triage leaves
unrequested arrays absent.

The direct service retains its earlier unfiltered default and supports custom
`statementTiers` subsets by filtering one complete ALL result when no named
selection is supplied. CLI and MCP always supply their named selection.
For injected MCP providers that only understand the original tier filter,
the adapter still passes actionable and important tiers and removes no-impact
statements from focused results.

Background jobs can take seconds to a minute. Stored labels
remain useful across classifier changes, so model/formulation can differ between
items. Missing or unparseable notes are never evidence of no risk.

## Text evidence

Default text leads with the package and release pair. Preserve upstream
support warnings, registry facts, direct exposure and assessment gaps even
with zero confirmed findings. Include the unknown-advisory lookup when
needed. Compact text keeps the before and after counts, omits zero deltas
and labels incomplete coverage alongside the affected counts. Each confirmed
target example has its own line. A single review with confirmed direct
findings links to the target version through `pkg vulns` or `pkg_vulns`.
For single pairs, show up to two matching changes. Give confident
action labels priority over uncertain actions and then other matches.
Retain producer order among selected items. Whole-range counts include
uncertainty independently of the filter. Batch rows show original positions
and omit quotes. Request one pair for a preview or use verbose for all matches.

Detailed text uses these tags.

- MUST_ACT: `[!behavior]`, or `[!]` when kind is absent.
- SHOULD_KNOW: `[security fix]`, or `[should know]` when kind is absent.
- Backend `ambiguous: true`: muted `(uncertain)`; never a client confidence cutoff.
- NO_IMPACT: plain bullet.
- Null classification: `[unclassified]`.
- UNCLASSIFIED: `[too long to classify - read it]`.

Headings, predecessor context and nested evidence remain intact. A compact
statement or context of several lines keeps them as an indented list. Confident and
uncertain action statements use full backend-bounded text. Compact non-action
quotes use at most 240 Unicode characters and an explicit verbose expansion
hint. `--verbose` / `verbose: true` expands all bounded quotes, batch reports and
security/dependency examples. It does not fetch uncut text or original notes.
Backend text/context truncation separately requires verbose JSON for full text.

The API deprecated the keyword heuristic in favour of classified changelog
statements. Upgrade reviews no longer request or expose entry `signals`,
`keywordEntries`, `totalKeywordEntries`, `breakingSignals`, `migrationSignals`
or summary `withBreakingSignals`. Detailed text renders classified and generated
statements without keyword quotes or signal lists; compact text omits keyword
counts. Version dates and fallback URLs come from ordinary entry metadata.
Metadata available only through deprecated keyword entries is no longer shown.
Source groups nest beneath the version header; the client does not invent URLs.

All untrusted quotes, headings, context, dates, versions and URLs follow terminal
sanitization and prose wrapping. Formatter punctuation is ASCII; backend Unicode
is retained. Long locators remain intact. Color only styles trusted annotations.

Compact batches show one triage row per review, sorted by whole-range confident
MUST_ACT counts. Uncertain counts are separate and never a secondary ranking key;
ties retain backend order. JSON order remains backend order. Rows retain target
deprecation, security, compatibility, dependency and unknown facts.
Summary and verbose views retain available release-specific classification
gaps, generation notices and retry targets. Both GraphQL and native REST
supply generation evidence through statement coverage. Compact JSON carries
the original generation reason in `changelog.analysis[].reason` and keeps
distinct reason codes in separate groups. Both JSON views include
`reviews[].latestVersion` when the registry reports it. Missing evidence cannot
establish whether commit analysis ran.

## Verbose JSON migration

The top-level summary/reviews envelope and security, compatibility, dependency,
unknown and ordinary entry facts remain. Deprecated keyword heuristic fields
are omitted from JSON. Enum spelling is normalized to
lowercase. Existing null omission conventions apply to optional evidence, while
`classification: null` remains explicit and carries
`classificationStatus: "unclassified"`. False
ambiguity and zero numeric values remain evidence.

The complete detailed collection replaces `changelog.riskItems`:

```ts
interface UpgradeStatements {
  selection: "focused" | "actionable" | "important" | "all";
  count: number;          // items.length, after complete collection
  totalCount: number;     // all parsed retained statements, before filtering
  matchingCount: number;  // size of the complete selection
  items: Array<{
    version: string;
    position: number;
    sourceIndex: number;
    sourcePosition: number;
    heading?: string;
    source?: string;
    url?: string;
    commits?: string[];     // at most one URL, or full SHA when URL is unavailable
    commitsOmitted?: number;
    text: string;
    textTruncated: boolean;
    fullText?: string;      // omitted when identical to text
    context?: { heading?: string; text: string; textTruncated: boolean; fullText?: string };
    classification: null | {
      tier: "must_act" | "should_know" | "no_impact" | "unclassified";
      ambiguous: boolean;
      kind?: string;
      tierConfidence?: number;
      kindConfidence?: number;
      model: string;
      formulation: string;
    };
  }>;
  coverage: Array<{
    version: string;
    status: "classified" | "not_assessed" | "without_notes" | "unparseable";
    statementsTotal: number;
    statementsAssessed: number;
    statementsNotAssessed: number;
    statementsNoImpact: number;
    statementsUnclassified: number;
    generation?: { status: "generated" | "pending" | "not_generated"; reason?: string };
  }>;
}
```

JSON selects fullText and sourcePosition, including complete context text, and
requires confidence/model/formulation fields on non-null classifications before
normalization. Per-item provenance is not collapsed to one formulation per review.
The shared response adapter omits identical text/fullText copies and boilerplate
notices. Commit evidence is one authoritative locator with an omitted citation
count; generation is a compact status/reason object. CLI and MCP smoke validation
requires statement text and accepts optional string fullText. See
[the shared changelog JSON contract](pkg-changelog.md#json-compatibility).

`riskCoverage` retains versionsClassified, versionsNotAssessed,
versionsWithoutNotes, versionsUnparseable, unitsNoImpact, itemsMustActConfident,
itemsMustActAmbiguous, itemsShouldKnowConfident, itemsShouldKnowAmbiguous and
itemsUnclassified. Each tier total is confident plus ambiguous. Remove
`itemsOmitted`: it describes the deprecated 50-item backend risk API, not complete
statement evidence. Neither that old API nor a synthesized compatibility riskItems
array is selected or returned.

This is a pending minor migration for both public 0.x artifacts. Consumers must
read classification fields under each statement, handle nullable classification
and use collection/coverage counts rather than the old cap. Core and shared
legacy risk-item types/options/helpers are removed after consumer migration.
The public `@githits/mcp/smoke-test` helper now validates the complete statement
contract and rejects legacy cap fields. Hosted adoption requires the new aggregate
statement schema in production before release/deployment; this increment verifies
dev and does not deploy either server.

## Other evidence and fact-reporting rules

Reviews retain optional `migrationGuides` entries with `url` and `label` in JSON.
CLI and MCP text show one short link per guide, including informative labels,
in detailed reports and compact batch triage. Empty or absent lists add no text.
The backend owns guide selection for major-version crossings; the client never
fetches guide content. The query requests guides in every output mode.

Guide availability depends on stored migration-guide results on the backend.
A dev check on 2026-10-26 rejected the full 30-review JSON projection with guides
and optional security/dependency evidence at complexity 502 against a limit of
500; the same request without guides succeeded. Backend query-budget support for
this projection is a prerequisite for rollout. The full request passed on dev
on 2026-10-27 (PR #519). Release verification on 2026-10-29 also passed against
production: a 30-entry Express 4.18.2-to-5.1.0 JSON batch with transitive security
and dependency-issue evidence returned all 30 reviews with guide metadata.

Both JSON views include `reviews[].security.bundledComponents` when the service
reports bundled software with known advisories. A null result is normal and adds
no output. An empty list means both checks finished without matching advisories.
A null version list means unknown, while an empty list means no copy was found.
Both text views show the target count first, followed by nonzero counts for
fixed, added and unverified findings. These groups can overlap. Use
`targetAffectedCount` directly for known target findings. It may be null or
include findings that could not be classified as new or retained. Counts can
overlap across components and must not be added to the package totals.

The detailed query fetches each direct advisory list once and restores the
equivalent JSON names locally to stay within the 30-package query budget.
Direct advisory deltas use backend logical advisory identities (`id` and
aliases). Verbose JSON retains the `introduced`, `fixed`, and `unchanged` aliases.
Retained current advisories have no confirmed fix in this comparison.
A later release may fix them. Use the confirmed target list for affectedness. Transitive diffs are
package/advisory-aware. A changed dependency version with the same affected
advisory remains still present. A package can have both introduced and retained
advisories. Security pages retain `totalCount` and `truncated` metadata.
Security page bounds are independent of statement selection.

Verbose review text and JSON select the backend's `advisoryPublications` on
findings they expose. Direct pointers belong to the comparison-side advisory
row. Transitive pointers are associated with the IDs in the package row's
`advisoryIds`. Text gives each visible finding a reference to its original
publication and prints each URL once across the review.

Compact text shows up to two confirmed open direct advisories per target.
Malicious-package advisories come first, followed by descending severity.
Severity labels supply the lower threshold when no numeric score is available,
and producer order breaks ties. The omitted count covers additional confirmed
target findings. Assessment status and unknown advisory counts describe
incomplete coverage separately. The compact GraphQL request selects publications
only on target advisories. The native CLI and MCP request
`security.direct.publications` for compact text batches. Both implementations
reference one original URL per displayed finding when available and print each
shared URL once across the batch. Native verbose views select
`security.direct.all_publications` and, with transitive security enabled,
`security.transitive.publications`. Text numbers only sources for displayed
findings. Verbose JSON keeps original IDs, publisher names, URLs and finding IDs.

Undefined target deprecation means unknown, not false. Direct dependency set or
constraint changes remain install facts. Transitive graph changes provide context;
root/synthetic graph nodes are excluded by the backend. Peer changes and
compatibility notes are factual. Runtime engines/versionDiff are not invented.

Per-statement agent classifications are quoted evidence with provenance, never a
package-level score, risk level or compatibility verdict. They express the model's
reading of a statement, not applicability to the caller's code. The calling
agent/user owns assessment and local testing. Never label an upgrade safe or
approved from absent statements, missing notes or zero counters. Supersession,
reverts and private-code applicability remain limitations recorded in
[open-backlog.md](../plans/open-backlog.md).

## Unknown vulnerability evidence

Direct current/target JSON summaries retain `unknownVulnerabilityCount` and
`assessmentStatus`, except for filtered zeroes where `NON_AFFECTING` cannot
establish a release-wide verdict and is omitted. Detailed text adds a Current/Target assessment line for
unknown advisories or a non-implied status. Unknown totals include the all-count
and a complete package/version target in CLI or MCP follow-up syntax. Implied
AFFECTED/NON_AFFECTING statuses add no text. Status-only uncertainty is explained
in human words; future backend status values remain verbatim.

Compact batch triage shows unknown advisory counts and non-implied uncertainty,
omitting redundant statuses. Generic unknown-detail messages appear below compact
rows. Verbose batches reserve those messages for each package's detailed report,
so they appear once. Each transitive package row gives the total affected count
and labels the maximum severity separately, as in `2 affected, highest 8.7 high`.
The maximum describes the most severe affected advisory. For individual
occurrences, use `pkg vulns --transitive --scope all`.

The query selects `unknownDetails` as the single source of unknown prose. The
core service derives its compatibility `unknowns` array from detail messages;
the response normalizer passes it through without deriving or deduplicating it
again. Detailed text renders `unknownDetails` alone. Details retain the
backend section, arbitrary code, message and optional retryability. Compact text
shows readable section labels under Coverage gaps. Verbose TypeScript text
shows the same readable labels and preserves the message and version
suggestions. The structured details in JSON retain the original codes.
Retryability is selected for summaries and verbose JSON. Compact batch queries
omit assessment details except for target reasons used in text.

Advisory lists contain affected advisories from a comparison side, so JSON omits
implied AFFECTED status and empty assessment-reason arrays on current/target and
diff rows. Other statuses and nonempty reasons remain explicit. Diff text omits
NOT_ASSESSED because the producer builds these rows without a concrete report;
it does not establish uncertainty about their comparison-side affectedness. The
raw status stays in JSON. Other non-implied statuses still appear in diff text.

Native selects `security.direct.assessment` for text and verbose JSON. The public
API assesses only the rows of the current and target release, so native JSON has
no status on diff rows. Diff text takes a fix disagreement from the row with the
same ID in the release it is about, as TypeScript does.
