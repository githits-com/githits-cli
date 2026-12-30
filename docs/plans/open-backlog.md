# Open backlog

## Preserve rotated OAuth sessions across credential reads

The cold review of PR #683 found that both clients can lose a rotated refresh
token if a post-exchange credential read fails. Released TypeScript CLI
`v0.44.0` already rereads before saving. The typed keychain read deadline added
in #667 is absent from that release. The published `@githits/mcp` package
delegates credential access to its host.

Auth storage owns the session and the existing shared `auth.lock`. Audit
supported credential writers before using the locked snapshot to commit
rotated credentials. Preserve comparison for any writer path that bypasses
the lock. Exercise a real macOS keychain prompt, both orders of concurrent
login/logout in separate processes, a malformed successful OAuth response,
and Windows chunk data and sentinel failures.

PR #683 retains retryable `KEYCHAIN_TIMEOUT` when proactive credential reads
stall. Continuing with a cached bearer can use the previous account after
concurrent sign-in, or a rejected session whose cleanup did not complete.
Review the equivalent unconfirmed-session risk in existing TypeScript
fallback after other local storage failures when the transaction can
establish current session identity. Cover a failed terminal clear with a
legacy credential that becomes readable later. The same audit should verify
the interactive `githits init` non-throwing probe and login's existing-token
check when the companion registration is absent.

## Structured validation error recovery

Follow up on PR #485 once the API returns stable validation details.
See the current behavior in
[version and ref error recovery](../implementation/version-ref-error-recovery.md).

Outcome: consume structured `VALIDATION_ERROR` facts, including `input_path` and
`reason`, and give CLI users and MCP callers recovery guidance in their own flag
or argument names. Preserve complete decoded facts in JSON and pass backend
prose through for unknown reasons or incomplete shapes; do not scrape messages.

Ownership: core services decode the backend contract; shared presentation and
CLI/MCP boundaries own user wording and native syntax.

Acceptance: verify the shipped producer contract and real responses, then add
parser, formatter and actual-surface tests for known reasons, malformed/missing
fields, unknown reasons, CLI/MCP JSON preservation and native guidance. Run the
affected CLI/MCP smoke suites and targeted agent evals. Grep `target_issues` and
indexing recovery remain separate contracts.

Grep currently drops `input_path`, `reason` and `expected` in
`mapGrepError()`. Verify the response identifies the affected target
before suggesting `--path` or `--path-prefix` for an extra operand.
Do not infer a path from error prose or preparation `target_issues`.

## Optimize overall tool routing and investigation instructions

The [public evaluation for PR #439](https://github.com/githits-com/githits-cli/actions/runs/36717422684)
had seven successful grep calls with reusable read locators. Source investigation
still made avoidable reads before locating usages, and mixed-docs runs added
site scopes despite package-selected hosted docs already being included. Adding
an explicit site extends coverage; it does not narrow existing package docs.
The durable comparison is in
[agentic-eval-metrics.md](../implementation/agentic-eval-metrics.md#unified-mcp-grep-versus-release-0240--2026-09-30).

Outcome: make the normal investigation route accurate and efficient. Verify
whether search or grep gives better evidence for identifier usages before
prescribing either universally; the attempted paired Express CLI comparison
produced no results because both processes timed out on the local auth storage
lock. Do not treat that as tool performance or result-quality evidence.

Ownership: tool descriptions own selection and scope semantics; the shared
routing guide owns cross-tool strategy. Keep its public MCP skill copy aligned.

Acceptance: compare the same pinned Express identifier task through search and
grep, inspect the actual usage evidence and output size, then evaluate the
source-grep and mixed-docs workloads under intent and full guidance against the
recorded four-cell baseline. Preserve exact locators, truthful coverage and
version attribution, and avoid an unnecessary prerequisite search/read step.
Single-run token changes and self-reported confidence are not quality scores.

## Upgrade-review skill guidance after release

The API deprecated the keyword heuristic in favour of classified changelog
statements. Once the removal ships, update `skills/githits-package/references/package.md`
to remove the keyword-hint promise, explain compact upgrade defaults and show
verbose JSON for selected statements. Then run
`bun run plugins:generate` and `bun run plugins:check`. Public skills describe
released behavior, so this update waits for release. Acceptance: the package
skill and generated copies match the released upgrade-review output contract in
[upgrade review](../implementation/pkg-upgrade-review.md).

## Upgrade review evidence completeness

The aggregate `changelog.evidence` field returns per-version coverage and
the complete selection beyond the legacy risk-item cap. See the
[upgrade review contract](../implementation/pkg-upgrade-review.md).

Structured supersession/revert relationships remain unavailable. That requires
backend API design, not client heuristics, and stays outside this migration.
Preserve the concrete requirements in the
[upgrade review limitations](../implementation/pkg-upgrade-review.md#other-evidence-and-fact-reporting-rules).
Consumer applicability remains the calling agent's job.

Concrete remaining case: Express 5.2.0 describes a security fix for
CVE-2024-51999; 5.2.1 says the prior change was erroneous, reverted, and the CVE
rejected. Separate versioned quotes are available, but no field links the earlier
claim to its correction. A reader must reconcile them manually; tier counts do
not describe the effective state at the target version.

Outcome: backend-provided supersession/revert relationships that retain the
original statements and cite the correcting statement's version/source evidence.
Acceptance: fixtures for that Express range expose the relationship with locators
and provenance; clients can display it without keyword-based guessing or a
package verdict. This needs backend/domain design and remains outside the
completed statement migration. Private-code applicability still requires local
usage inspection and before/after checks by the caller.

## MCP output size for large upgrade reviews

A test with 30 identical Django 3.2 to 5.2.1 reviews with `changes: "all"` and
dependency issues returned 41,280 statements. JSON occupied 32,189,853 bytes
on one stdio line. The MCP client SDK rejected it at its 10 MiB limit, although
the raw response decoded and matched the CLI. The same request used 25,709
bytes in compact text and 8,590,884 bytes in verbose text.

Default summaries omit full statement lists. Replay the full case with
`verbose: true` when testing transport. The client line limit applies independently of GraphQL fetching. Establish how
MCP clients can receive the complete selection and verify this batch through
the SDK against CLI JSON without truncation or lost coverage. Verify hosted
MCP result handling with the same 30-review request.

## Native upgrade-review JSON memory

The same 30 Django reviews with all statements and dependency issues produced
41,280 items and 27.9 MB of CLI JSON from a 41.8 MB public API response.
Moving the projected array into the envelope reduced median peak RSS from
403 to 292 MB for the native CLI and from 426 to 293 MB for raw stdio MCP
([release replay](https://github.com/githits-com/githits-cli/pull/821)).
Both hosts still hold the typed batch, the full projected JSON tree and the
output string together during serialization.

To reduce peak memory further, have the shared upgrade-review formatter
serialize one projected review at a time into the output buffer. This bounds
temporary JSON trees by the largest review while preserving a single result.
Replay the same input in fresh release processes and demonstrate lower peak
RSS on both hosts with byte-identical JSON, including key order, duplicate
reviews, complete statement text and coverage. This leaves the MCP client
line limit above unchanged.

## MCP upgrade-review package coordinates

`pkg_upgrade_review` accepts one package as `target` with `from` and `to`, or as
a `target` range such as `npm:zod@4.3.6..4.4.3`, besides the structured fields
and `packages[]`. Package evals also showed agents passing `targets` with
`pkg@from..to` ranges for batches, which is still rejected; `packages[]` stays
the batch form. Decide whether a compact batch input is worth a second batch
shape. A change needs equivalent single and batch normalization and actionable
errors for invalid endpoints. See the [current tool arguments](../implementation/tools.md#current-tools).

## Packagist v-prefixed versions

The [Rust parity audit](rust-parity-audit.md#live-cases-and-findings) found
that both clients accept `packagist:monolog/monolog@v3.8.1` for `pkg_info`.
For `pkg_deps`, TypeScript rejects that input and Rust resolves it to 3.8.1.
Decide the rule for the TypeScript callers that enable `rejectLeadingV`
(dependencies, changelogs, vulnerabilities and upgrade reviews). Align
the Rust parser and cover both CLI and MCP with prefixed and bare versions.

## Package guidance in the MCP guide

The CLI package skill (`skills/githits-package`) is not part of the MCP guide.
Three candidate package sections (548, 265 and 550 words) were evaluated against
main's short package text on the 13 `package-*` workloads (Codex, 5 repeats per
build): none reduced calls, time or cost, and high-confidence answers dropped.
Those workloads are package questions; none is a project dependency review, so
the review guidance was not measured. Before adding review guidance to the MCP
guide, add review-type workloads and require no regression on the package
workloads. Repeat runs of one build differed by about 15%, so compare builds
with several repeats run concurrently.

## Exact runtime advisory coverage in upgrade review

The public upgrade review exposes affected-package deltas and aggregate
transitive coverage from a publisher graph. To reuse the evidence for a
project lockfile, callers need status and source scope for their exact
registry, package and version. Define which source and coverage fields
the public API must return before changing the client workflow.

Compare HTTPX and Starlette lockfile pins with the publisher graph.
Reuse a complete check only for an exact match with equivalent source scope.
Look up changed pins and incomplete or absent results separately. Measure
the cost of these follow-ups separately from a full inventory.

## Unified MCP grep controls

Revisit context and total versus per-file limits only with evidence from current
unified `grep` calls. The MCP descriptor owns control selection and the backend
owns traversal and coverage. Any simplification must preserve verified scoping,
pagination, and result-diversity needs. See the
[unified grep contract](../implementation/unified-grep.md).

## Verify search name qualifier composition

The production follow-up after [PR #397](https://github.com/githits-com/githits-cli/pull/397)
found that symbol search for `name:createApplication` returned the Express
symbol, while `name:createApplication AND kind:function` and
`createApplication name:createApplication` returned no hits from the same
indexed snapshot. Code search returned other names even with the name
qualifier. Reproduce both cases on the current backend and verify which
source-specific semantics are intended. The backend owns query compilation and
reports unsupported features through `sourceStatus`. The CLI and MCP forward
the same inline query, so parity alone cannot settle the producer contract.

## Cargo alias rollout and hosted adoption — 2026-10-19

Client implementation accepts `cargo:` / `cargo` as crates.io aliases; canonical
identity stays `crates` / `CRATES`. See
[registry input aliases](../implementation/package-registry-aliases.md).

On 2026-10-19, paired CLI and local MCP checks with `serde@1.0.228`
matched on metadata, search and read. List and grep preserved the input
spelling in request labels. Missing-version checks returned matching
`VERSION_NOT_FOUND` results and canonical `crates:` retry actions.

Repeat those checks with the published CLI and hosted MCP. Verify both
spellings for package metadata and for list, read and grep, which forward
the original target. Confirm matching package identity, source evidence
and recovery actions before marking support complete.

## Bundled files that a distribution build above already lists

Verbose `pkg vulns` can print a bundled file twice in one case. Two affected
groups of the same component version and wheel match different files, and the
distribution build printed with the first group also has the second group's file.
The file is then under that build and again as the second group's own `File:` row.
Both clients do this.

Not seen in practice. On 2026-12-29, verbose reports of 82 releases of 56
packages that bundle native libraries were read from production with 0.50.0. In
33 reports a bundled component was affected. In 9 of them an affected group had a
distribution build, and none had this case. It is possible because some builds
have more files than their group matches, such as the OpenSSL build in memray.

Proposed fix, for both clients in one change: a build printed inside a group
lists only the files that group matches. A later group prints its file once and
names the build, for example `File: b.so (build 1-51 above)`. Files of the build
that no affected group matches stay visible in the component coverage section.
Do this when a real report shows the case.

A partial overlap is separate and intended. In `pypi:opencv-python` one FFmpeg
group matches libavcodec and the next matches libavcodec and three more files.
The second group lists all four, because its rows say which files it matches.
