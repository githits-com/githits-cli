# Compact upgrade reviews by default

## Outcome and release decision

A developer or agent can compare what remains exposed, what changes and what
still needs checking in one call. Make single and batch `pkg upgrade-review`
and `pkg_upgrade_review` compact in text and JSON, across TypeScript and Rust.
Ship one intentional pre-1.0 breaking minor change for **both** npm packages
alongside the pending advisory lookup break if still unreleased. The existing
[fragment](../../changes/unified-advisory-cli.fixed.md) affects only the CLI.
Both manifests are 0.46.0 at ab3eb09. The release owner determines actual
versions. No release, publish, deployment or backend work in this plan.

**Assumptions.** The user is open to a second break. This plan recommends
changing the default, with explicit detailed output for automation. No new
flag or protocol. The release must carry a migration example for both packages.
**Open decisions** none for planning. Recheck release timing before implementation.
**Dependencies** existing PkgSeer evidence and public aggregate field groups,
paired CLI/MCP release and eventual hosted adoption of the published MCP package.

A new summary flag would leave the expensive path as the easiest call and add
invalid flag combinations. Keeping jq alone still fetches and serializes
everything. Removing detailed JSON would break evidence consumers without a
migration path. Keep existing service APIs and the complete detailed projection.

## Evidence and limits

- [Measured after #839](https://github.com/githits-com/githits-cli/pull/839#issuecomment-7780701300).
  Express 3.21.2 to 4.21.2 took 128 TypeScript lines (127 native), 113,604
  JSON bytes. Django 4.2.1 to 5.2.1 took 90 lines and 343,205 bytes.
  Local jq produced 1,583 and 954 bytes. It omits target advisory locators,
  peer changes and dependency details so it is only a size reference.
- Dev, Dec 17. GraphQL evidence with totalCount, matchingCount and coverage
  but no items, and REST changelog.statements.coverage agreed on 73/734 and
  244/630 focused, 26 and 124 actionable. A reduced GraphQL selection with
  both optional checks and 30 alternating positions returned all 30 for
  `all`. REST coverage-only returned no items. Existing compact TS batch
  skips evidence entirely so it cannot supply filtered totals as written.
- The [MCP size case](open-backlog.md#mcp-output-size-for-large-upgrade-reviews)
  rejected 32 MB at 10 MiB. Default summaries must pass that case.
  Verbose SDK delivery of exceptionally large evidence and native full-output
  memory are separate existing backlog items. Keep both open. Recommend
  narrower batches or CLI full JSON for large exports. No generic output
  limiter, paging, hidden fan-out, infrastructure or keyword risk inference.
- Supersession, runtime applicability and an accept/reject decision remain
  outside the report. Keep existing input grammar, 30-position cap, scope,
  severity and changes filters, typed errors, auth timing, exits and annotations.
  No changes to standalone changelog, vulnerabilities or dependency commands.

## Public contract

| Request | Result |
| --- | --- |
| Default text | Decision facts for one pair or compact batch rows. No statement dump. |
| `--json` / `format:"json"` | Compact structured reviews in request order, including duplicates. |
| `--verbose` / `verbose:true` | Existing detailed text, per-release quotes, sources and dependency evidence. |
| Both | Existing verbose JSON including full matching items, original entries, aliases, evidence and provenance. |

Use the same address, flags and filters to expand. Consumers of old plain JSON
add verbose before upgrading. Existing verbose JSON may carry **more** native
provenance and unshortened reasons than old plain JSON. Do not promise byte
identity between those modes. Keep the verbose contract stable. Compact JSON
adds `view:"summary"` alongside existing `summary`, optional `filter` and
`reviews`. A missing view on older servers or detailed output never proves a
summary. Preserve error envelopes. Hosted clients can receive the old contract
until remote-mcp adopts the new version.

Each compact review contains the following groups. Use existing camelCase,
enums and units. Use counts from validated full groups or producer totals,
never preview lengths. No dummy empty detail arrays. Omit unavailable values,
keep measured zero and false and nullable support deadlines. Keep a reason
when requested evidence is incomplete. Distinguish skipped optional checks
from requested unavailable checks via effective request metadata in the
envelope (`checks.transitiveSecurity`, `checks.dependencyIssues`, effective
minimum severity). Preserve explicit changes echo.

| Group | Required meaning |
| --- | --- |
| Identity | registry, name, currentVersion, targetVersion, versionDelta, latestVersion when supplied (GraphQL only) |
| lifecycle.current / target | Preserve native findings, retained warnings, safety flags and compact reasons. upstreamSupport carries product, line, status, endsOn, stale and unique source URLs. Keep nonempty statusEvidence even for fresh lines. Retain per-claim observations and gaps for stale, disputed and unknown evidence. Keep actionable gaps on fresh lines too. Omit routine date-unknown duplication when endsOn is null. Preserve legacy positive deprecation per side only without a native notice. |
| security.current / target | affectedCount, unknownVulnerabilityCount, allCount, assessmentStatus. Missing assessments stay unknown. Keep independent unknownDetails even with zero unknown advisories. |
| security | addedCount, fixedCount, notAddressedCount from added, removed and notAddressed respectively. No duplicate aliases. targetExamples holds up to two confirmed open IDs with severity, malicious marker, source URL and reported fixed versions where supplied. Include omitted count. Reuse compact batch malicious-first severity ordering with stable ties. |
| security.transitive | Current and target affected package totals, introduced, fixed and still affected package counts. Overlaps are possible. Preserve truncation indicators relevant to the numbers. |
| changelog | riskCoverage with confident and ambiguous counts separately, statements.{selection,totalCount,matchingCount}, compact analysis notices and retry locators for unavailable or pending evidence. Whole-range counts never become filtered counts. Single pairs include up to two changeExamples. No full items array, body, classification model, sampled entries or per-release inventory. |
| Other facts | migrationGuides, peer-change count and first ten peerDependencyChanges with omitted count (a replacement can span two strings), compatibility-note count when available, direct dependencies added/removed/changed counts, requested dependencyIssues totals and introduced categories, structured unknownDetails with section, code, message and retryability when supplied. No duplicate unknown strings. |

For one pair in either compact format, choose up to two matches. Prefer confident
must_act, then uncertain must_act, then other matches. Break ties and display
in source order. Retain the package_versions fallback notice. Include release
date and entry link when available, version, original text, heading
and necessary context, source link when present, truncation, tier, kind and
ambiguity. Show the remaining count. Two examples let the reader name actual
changes alongside the two advisory examples. Five can dominate the report.
Counts alone force a second call even to see one action. Batches compare
counts without statement examples. Drill down by position to one pair.
Keep the existing host-specific pkg vulns --scope unknown follow-up for each
side with unknown advisories. Verbose review cannot retrieve those rows.

Example proposed JSON excerpt for Django, with the surrounding fields omitted.

```json
{
  "view": "summary",
  "reviews": [{
    "registry": "pypi", "name": "Django",
    "currentVersion": "4.2.1", "targetVersion": "5.2.1",
    "security": {
      "current": {"affectedCount": 50}, "target": {"affectedCount": 51},
      "fixedCount": 21, "addedCount": 22, "notAddressedCount": 29
    },
    "changelog": {"statements": {"selection": "focused", "matchingCount": 244, "totalCount": 630}}
  }]
}
```

Text leads with identity, current and target exposure, support and incomplete
checks. Present actionable migration guidance and peer changes before lower
priority counts. Show most important target IDs with their original links,
then one host-specific expansion instruction. Suggest --changes actionable
with --verbose for required actions, clearly distinguishing a narrower filter. Reuse source references across
the report. Counts are never approval or proof of safety. Keep actionable
details, reasons and citations even when they exceed the target width or
line budget. Wrap prose and preserve identifiers and URLs. Keep stable
confident-action ranking for batch text and original positions for drill-down.

Proposed 40-column excerpt, using the measured Django case.

```text
pypi:Django 4.2.1 -> 5.2.1 (major)
Direct: 50 -> 51 affected
21 fixed, 22 added, 29 without a
verified fix

Upstream security support
  Current: 4.2 ended 2026-04-07
  Target: 5.2 until 2028-04-30
  Source: endoflife.date
  WARNING: The current line may no
    longer receive security fixes.

Changes: 244 of 630 match focused
  Action: 97 (+27 uncertain)
  Review: 115 (+5 uncertain)
  5.2 [behavior] django.contrib.admin
    The value of a
    `~django.db.models.URLField` now
    renders as a link.
  ... (second example and links omitted)
Use --verbose for matching statements.
```

Show only known dates. Ordinary supported and unmapped pairs stay quiet in
text. Never infer support from package names, source repositories, a date
gap or local time. No support inference from a registry event. Distinguish
stale, disputed and unavailable schedules. Preserve both release identities
even when only one maps. Keep one warning per pair naming the ended side(s).

## Delivery

### 1. Ship the compact default and complete expansion together

**Outcome** Both runtimes and hosts agree on shared facts and preserve
the detailed path. Respect existing UPGRADE_REVIEW_JSON_GAPS in scripts/cli-smoke.ts.
REST lacks latestVersion and generation. Native shows classification gaps
and their retries but cannot claim a pending commit analysis. Preserve generation
notices and available retry locators in TypeScript. Never synthesize missing facts. One coordinated PR prevents mode drift. **Assumptions**
the existing aggregate remains available, and one request per ordered batch
is sufficient. **Dependencies** the fields verified above. **Open decisions**
none. Estimate 800–1,200 implementation lines plus focused tests using existing
fixtures and at most 5 KB of new synthetic evidence. Stop and reassess before
the repository size ceiling. No committed live payloads.

1. Pin old verbose contracts, error behavior, paired compact examples and
   selected fields first. Use existing mock service factories and native
   UpgradeReviewApi fixtures. Include a consumer that previously read
   `reviews[].changelog.statements.items` and now requests verbose JSON.
2. In packages/mcp/src/shared/package-upgrade-review-request.ts resolve
   verbosity before format. Keep format as serialization and verbose as
   evidence depth. CLI and tool handlers pass the same normalized intent.
   In packages/core-internal/src/services/package-intelligence-service.ts
   isolate summary selection and validation from full statement validation.
   Preserve legacy direct service default and custom tier callers. Use
   a typed optional `packageUpgradeSummary` on the exported
   `PackageIntelligenceService` for reduced wire results (single with items, batch coverage only).
   Implement it in the concrete client and forward it through the lazy
   src/container.ts adapter. Cover the unavailable provider in
   packages/mcp/src/mcp/server.ts and both mock factories. An existing
   injected provider exposing only packageUpgradeReview receives one detailed
   call with the original filters and projects the same summary from that
   evidence. Choose by method availability before sending, never on failure.
   This avoids fabricating absent item arrays or widening the existing
   detailed method's return type. Keep the injected provider contract exercised by 4f50eeb and
   src/tools/package-upgrade-review-parity.test.ts. This is a public
   McpToolServices input. Use the same projector, no separate legacy
   formatter. Test both provider shapes outside aliases.
3. Select coverage, matching and total counts with the effective selection
   for all compact calls. Batches omit items. A single pair also needs
   matching items for the preview. Use existing text evidence fields in
   both formats, excluding fullText, commits and model metadata. There
   is no producer limit for ranked examples, so single wire cost can
   remain high. Keep existing item validation where selected. Validate returned positions,
   counts, version membership and coverage totals without requiring items in batches.
   Reject impossible totals and missing required evidence through existing
   protocol errors. Keep full item validation for detailed views. Never
   substitute a second request or a zero-filled summary.
4. Select target advisory ranking fields, IDs, fixes and publication links.
   Request just IDs for count-only direct deltas, names for direct dependency
   counts where scalar totals are unavailable and only totalCount/truncated on
   transitive pages. Skip body, batch quotes, samples, duplicate advisory aliases,
   current advisory rows and transitive dependency lists. Keep lifecycle
   reasons, source, status, observation times, gaps, migration guides,
   compatibility, generation and unknowns. Keep both optional controls.
   Native crates/githits-tools/src/upgrade_review.rs uses StatementCoverage
   for batches or Changelog and StatementClassification for single previews,
   plus DirectSecurityPublications, DirectDependencies, Compatibility, Lifecycle,
   RiskCoverage, MigrationGuides and requested optional groups. REST is
   group-granular and can still supply unused details. Single previews need
   Changelog for dates, entry links and the fallback notice. In GraphQL
   select fallback and entry version, publishedAt and htmlUrl for singles. No gateway changes
   required. Preserve full selectors for verbose. Never weaken validation
   of externally supplied text or render untrusted terminal controls.
5. The shared TypeScript response module and native upgrade_review/project.rs
   own one summary per pair in each runtime. Project from the accepted result
   before building any full JSON. Share this data with the corresponding
   text formatter (native text.rs). CLI/MCP adapters own invocation syntax
   only. Core owns wire facts, never presentation. Reuse existing batch
   ranking, lifecycle and publication helpers. Remove superseded preview
   branches. Resolve the [notice comparison gap](open-backlog.md#typescript-upgrade-review-notices-and-source-links)
   by comparing full registry facts before shortening display reasons.
   Also match native transitive references in detailed text when a linked
   finding is absent from advisoryIds. Test that the dependency cites it
   and shared URLs print once. Close both parts of the backlog entry.
6. Update CLI help, canonical MCP factory argument descriptions and
   discovery tests. Use the plugin maintenance workflow and regenerate
   the native contract. Update pkg-upgrade-review.md, rust-workspace.md,
   mcp-cli-parity.md, relevant smoke assertions and consumer examples.
   Update tools.md, cli-commands.md and packages/mcp/src/smoke-test.ts
   (summary plus verbose JSON). Remove docs/implementation/upgrade-summary.jq
   and its links. Show the verbose migration for existing jq users.
   Extend the post-release skill backlog entry for
   skills/githits-package/references/package.md. Include hosted agent-session
   checks in the remote-mcp adoption handoff. Add one explicit BREAKING changed fragment,
   minor for both pre-1.0 artifacts. Explicitly supersede the five-example
   and full plain JSON promises of upgrade-review-preview.changed.md.
   Leave other fragments untouched per changes/README.md. At release
   preparation consolidate the two entries into accurate final wording in
   both changelog sections. Verify undated-package-support.added.md still
   holds for fresh status observations. If this misses the shared minor,
   re-evaluate timing before shipping. Never put it in a patch. Before
   release, rollback is a coordinated revert with fragment removal. After
   release keep shape selection explicit and migrate affected readers to
   verbose, without silently reversing the contract in a patch.

**Acceptance and comparisons**

- Four modes, one and 30 positions including duplicates, both runtimes,
  CLI and local MCP. Check counts against the corresponding full response,
  unchanged errors/exits, no extra calls, exact field selections, absent
  optional checks, nulls and zeroes. Test focused, actionable, important
  and all, severity, skipped transitives and requested issues. Explicit
  filters must yield the correct matching count. Empty, generated, pending
  and unparseable notes retain status, coverage and available recovery
  where exposed. Check known native omissions explicitly. Assert preview
  priority, original context, source, ambiguity, omission count and peer
  changes in both single formats. Include two uncertain actions before
  confident actions, two peers with both old and new constraints, and
  fallback notes with and without release links. Batches must not select statement items.
- Use Express and Django above. Preserve the unresolved Express CVE even
  with zero unknown advisory rows. Show Django's 51 target findings next
  to supported status. Include a small unchanged patch, stale and conflicting
  schedules, identical and different long notices, disputed applicability,
  malicious vs high severity, absent source, overlapping transitive groups,
  and a backported/reverted change without asserting applicability.
- Compare built Node and release Rust against a pinned main baseline with
  the same dev inputs. Measure lines at 40 and 80 columns, serialized bytes,
  decoded wire bytes, request count and elapsed time. Aim for at most 40
  lines at 80 columns and 5 KiB compact JSON per measured single. Investigate
  excess, never truncate warnings to pass. Replay 30 Django 3.2 to 5.2.1
  with all changes and dependency issues through CLI and real stdio SDK.
  Require complete ordered summaries below the 10 MiB client limit. Check
  full single JSON parity with the previous verbose result on fixed inputs.
  No claim of solving full batch transport. Check hosted behavior only
  once the package is adopted and deployed by its owner.
- Run targeted wire, formatter, parity and packed consumer tests, then
  Bun suite, build, typecheck, lint, plugin and package checks, CLI and
  MCP smoke with dev package cases, Rust fmt, clippy, nextest, deny and
  release build. Run paired descriptor-only and local MCP evals for
  package-upgrade-safety and the Express/Django comparison on the same
  model and inputs. Compare tool result bytes, tokens, calls and whether
  extra requests were needed for the decision facts. Inspect traces,
  final answers, metrics and isolation violations. Require accurate support,
  outstanding exposure, coverage and uncertainty without expansion for
  the comparison. A single review must identify a real prioritized change
  when supplied. Requests for quotes beyond the preview should expand deliberately.
  Report observed behavior separately from graded quality.

### 2. Reassess other package reports independently

**Outcome** identify remaining waste in info, vulns, deps and changelog
without copying the upgrade schema everywhere. **Dependency** measured
post-change behavior. **Assumption** each command serves a different decision.
**Unknown** which surfaces merit changes. Reorient after the implementation
merges. Record only demonstrated gaps in the backlog. No other breaking
changes included. Retire this plan after clean final review with durable
contracts in implementation docs, unresolved large work in the backlog and
verification on the owning PR.
