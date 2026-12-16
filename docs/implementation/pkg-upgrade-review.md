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
MCP accepts either `registry`, `package_name`, `current_version`, `target_version`
or `packages[]` containing those fields. Single and batch addressing are mutually
exclusive. The shared builder removes blank batch rows and rejects more than
30 upgrades before any service call. Go versions accept either spelling and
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

Transitive security defaults on; `--no-transitive-security` or
`skip_transitive_security: true` disables it. Dependency issue analysis defaults
off; `--dependency-issues` / `include_dependency_issues: true` selects it.
`--min-severity` / `min_severity` accepts low, medium, high or critical; low is
unfiltered, while the other values map to CVSS 4, 7 and 9.

### Detailed statement filters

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

Filters limit detailed quotes only. Whole-range security, classification counters
and batch ranking do not change. Detailed text always names the effective
selection and its exclusions. JSON always includes `statements.selection`, even
for an implicit default, and echoes only an explicitly supplied filter in the
top-level `filter.changes`. Compact batch text explains an explicit filter applies
to detailed reports.

## Compact JSON for triage

From the checkout root, filter a single report or batch with
[upgrade-summary.jq](upgrade-summary.jq) and jq 1.6 or later.

```sh
githits pkg upgrade-review npm:express@3.21.2..4.21.2 --json |
  jq -c -f docs/implementation/upgrade-summary.jq
```

This optional local projection keeps release identities, registry notices,
support, direct and transitive counts, changelog coverage, migration links
and unknowns. It omits individual advisories, dependency diffs and notes.
Use the original JSON for those details. Filtering does not reduce the
server response or change the CLI's JSON contract.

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
| Compact multi-package text | Whole-range coverage/tier counters, source/fallback, entry totals; no evidence field or entry arrays |
| Single text / verbose batch | Bounded statements, context, classification tier/kind/ambiguity, full assessment coverage and entry locator metadata |
| JSON | All matching items with uncut statement/context text, source positions, confidence and per-item model/formulation; ordinary entry bodies and metadata retained |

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

Unknown evidence follows lifecycle notices so incomplete checks are visible
before advisory details. Compact single-package text shows at most two
examples per direct advisory or transitive package group and five matching
changelog statements. Reserve slots for action items, then fill remaining
slots in source order. Keep the original display order and full counts.
Verbose text expands these examples. JSON keeps all matches. Changes leads with whole-range confident
and uncertain counts and classified/not-assessed/without-notes coverage. Versions
and sources follow backend order, with authoritative URLs beside their bullets.
There is no duplicate sampled-note dump or global numbered source table.

Statement tags preserve meaning without color:

- MUST_ACT: `[!behavior]`, or `[!]` when kind is absent.
- SHOULD_KNOW: `[security fix]`, or `[should know]` when kind is absent.
- Backend `ambiguous: true`: muted `(uncertain)`; never a client confidence cutoff.
- NO_IMPACT: plain bullet.
- Null classification: `[unclassified]`.
- UNCLASSIFIED: `[too long to classify - read it]`.

Headings, predecessor context and nested evidence remain intact. Confident and
uncertain action statements use full backend-bounded text. Compact non-action
quotes use at most 240 Unicode characters and an explicit verbose expansion
hint. `--verbose` / `verbose: true` expands all bounded quotes, batch reports and
security/dependency examples. It does not fetch uncut text or original notes.
Backend text/context truncation separately points to JSON full text.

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
Compact triage uses the existing range totals to flag incomplete classification
and suggest an exact changelog check for the target. Detailed text and JSON have
per-release assessment and commit-generation evidence. They report exactly which
analysis is incomplete and point to a retry for that release. An upstream note
availability gap refers to evidence acquired for the request.

## JSON migration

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

Direct advisory deltas use backend logical advisory identities (`id` and
aliases). JSON retains the `introduced`, `fixed`, and `unchanged` aliases.
Text counts retained current advisories as findings without a verified
fix. Use the confirmed target list for affectedness. Transitive diffs are
package/advisory-aware. A changed dependency version with the same affected
advisory remains still present. A package can have both introduced and retained
advisories. Security pages retain `totalCount` and `truncated` metadata.
Security page bounds are independent of statement selection.

Detailed review text and JSON select PkgSeer's `advisoryPublications` on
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
shared URL once across the batch. Native detailed views and JSON select
`security.direct.all_publications` and, with transitive security enabled,
`security.transitive.publications`. Text numbers only sources for displayed
findings. JSON keeps original IDs, publisher names, URLs and finding IDs.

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
`assessmentStatus`. Detailed text adds a Current/Target assessment line only for
unknown advisories or a non-implied status. Unknown totals include the all-count
and a complete package/version target in CLI or MCP follow-up syntax. Implied
AFFECTED/NON_AFFECTING statuses add no text. Status-only uncertainty is explained
in human words; future backend status values remain verbatim.

Compact batch triage shows unknown advisory counts and non-implied uncertainty,
omitting redundant statuses. Generic unknown-detail messages appear below compact
rows. Verbose batches reserve those messages for each package's detailed report,
so they appear once. Upgrade transitive security shows affected package summaries,
not the occurrence rows used by `pkg vulns --transitive --scope all`.

The query selects `unknownDetails` as the single source of unknown prose. The
core service derives its compatibility `unknowns` array from detail messages;
the response normalizer passes it through without deriving or deduplicating it
again. Detailed text renders `unknownDetails` alone. Details retain the
backend section, arbitrary code, message and optional retryability. Text renders
section/code/message generically, including future codes and version suggestions.
Retryability is selected only for JSON; advisory assessment detail is omitted
from compact batch queries.

Advisory lists contain affected advisories from a comparison side, so JSON omits
implied AFFECTED status and empty assessment-reason arrays on current/target and
diff rows. Other statuses and nonempty reasons remain explicit. Diff text omits
NOT_ASSESSED because the producer builds these rows without a concrete report;
it does not establish uncertainty about their comparison-side affectedness. The
raw status stays in JSON. Other non-implied statuses still appear in diff text.
