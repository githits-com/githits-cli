# Open backlog

## Native package license evidence

Before native cutover, close the package license evidence gap. The shared
`pkg_info` descriptor advertises license evidence, while the native REST
adapter currently models only the release license string. Verify the public
API can supply [release evidence](../implementation/tools.md#pkg_info-response-shape)
and add the native projection and parity checks. Preserve unresolved expressions,
publisher URLs, pinned reads and verbose-only archive retrieval in ordered batches.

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

## Validation error recovery after PkgSeer phases 3-4

Deferred from the completed version/ref recovery work in PR #485. Start after
PkgSeer public-error-catalog phases 3-4 ship and their actual validation shapes
are verified. The current client behavior is documented in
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

The CLI ergonomics reorientation after #533 confirms a concrete grep boundary:
the core error retains GraphQL extensions, but `mapGrepError()` currently drops
validation `input_path`, `reason` and `expected`. Producer source can attribute
invalid targets by zero-based `input_path: ["targets", index]`; deployed shape
availability still needs verification. Preserve validated facts before offering
conditional `--path`/`--path-prefix` guidance for an attributed extra operand.
Do not infer paths from error prose or reuse preparation `target_issues` for
input validation. Existing help-only guidance remains the supported behavior
until this contract is adopted; do not duplicate it in the Research increment.

## Optimize overall tool routing and investigation instructions

User deferred this follow-up until after unified MCP grep adoption on
2026-10-01. Scope is overall search/grep/read strategy, not an unfinished
unified-grep implementation.

Evidence: [PR #439 Braintrust run](https://github.com/githits-com/githits-cli/actions/runs/36717422684)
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

## Staged sign-in guidance at the next CLI release

On the release branch that includes the staged sign-in fixes in #769,
update step 6 of `skills/githits-onboarding/SKILL.md` before packaging
`githits`. Follow the [public skill lifecycle](../implementation/release-process.md#public-agent-skill-lifecycle).
The staged result takes precedence over a stale authenticated status when
a refresh could not be saved. Ask before running the returned forced login
command once storage is writable. If an invalid override gives
`not_checked` with a reason and no command, relay the fix without asking
for the value or launching login. Verify both cases and ordinary sign-in,
regenerate plugin copies with `bun run plugins:generate` and check them
with `bun run plugins:check`.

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

On dev, 30 identical Django 3.2 to 5.2.1 reviews with `changes: "all"` and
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

The TypeScript package tools reject a `v` prefix on Packagist versions
(`packages/mcp/src/shared/package-version.ts`), while the native client accepts
it (`crates/githits-tools/src/pkg_info.rs`). Decide the Packagist rule, apply it
on both clients, and cover it in parity tests.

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
registry, package and version. PkgSeer owns the assessment and has the
[Harbor findings](https://github.com/githits-com/githits-harbor-benchmark/pull/77#issuecomment-7583445791)
handoff. Decide the bounded coverage projection with PkgSeer before changing
client workflows.

Acceptance compares the Harbor HTTPX and Starlette lockfile pins with the
publisher graph. Reuse an exact complete check only for an equivalent source
scope. A different pin, incomplete or absent result, or broader scope still
needs a lookup. Measure scoped changed-pin follow-ups separately from full
runtime inventory because seven pins in both traces are unchanged.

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

Authenticated dev verification on 2026-10-19 distinguishes two endpoints and
their observed acceptance over time:

- Parallel AKS, `https://oss-aks-dev.githits.dev`, passes alias/canonical identity,
  package metadata and forwarded inventory/read/grep (separate authenticated backend evidence).
  Current built CLI and local MCP also passed 20 paired metadata/search/list/read/
  grep calls using the existing dev credential profile. Metadata/search/read JSON
  matched exactly; list differed only in requestedTarget, grep only in two raw
  target labels. All five payloads matched CLI/MCP for each spelling.
- Canonical dev, `https://oss-dev.githits.dev`, initially passed `crates` but
  rejected raw `cargo` with `VALIDATION_ERROR` / invalid_format in separate
  authenticated backend checks. A later same-day backend identity refresh passed
  both spellings. At 09:48 UTC, current-built CLI and local MCP then passed all
  20 paired metadata/search/list/read/grep calls and four missing-version calls
  on default dev services. Metadata/search/read matched exactly; list differed
  only in requestedTarget, grep only in two raw target labels. All five payloads
  matched CLI/MCP for each spelling, and identity/evidence fields matched the
  preserved AKS run. Missing-version errors and canonical retry actions matched
  per surface. This records earlier rejection and current acceptance; no DNS,
  routing or deployment mechanism is inferred. No deployment or routing change
  was made by this client task. Neither endpoint proves production or published/
  hosted-client availability.

Client source evidence was pinned to `serde@1.0.228`, served SHA
`a866b336f14aa57a07f0d0be9f8762746e64ecb4`: search had five code hits and hasMore;
inventory was CURRENT with three entries; Cargo.toml lines 1–12 matched (SHA256
`2310fd8f3fe22938fa967d07ce5434378cea7d439e7eaf2525a78a99a994e4a2`). Grep was a
bounded RESUMABLE_LIMIT page: three repository and two hosted-doc hits, no
unavailable targets in the client run. The earlier direct backend run had five
repository hits while selected docs were documentation_publishing. Neither page
is exhaustive. Latest-only metadata returned serde 1.0.229. After the recovery-only client fix,
a further four paired missing-version CLI/MCP calls returned equal per-surface
VERSION_NOT_FOUND payloads and canonical crates:serde@1.0.229 retry actions.

The original AKS run used process-local `GITHITS_ENV=dev` plus
`GITHITS_CODE_NAV_URL=https://oss-aks-dev.githits.dev`; other service/token overrides
were cleared. The later default-dev run used only `GITHITS_ENV=dev`, with every
service URL, token and auth-storage override cleared, including
`GITHITS_CODE_NAV_URL`. Both used the current Node-built CLI/local stdio MCP with
normal dev keychain credentials and refresh; no tokens were printed, copied or
handled manually. The default-dev run used client code at `5907c2b` (docs HEAD
`aadbc1a`); its captures were saved separately from the original AKS evidence.
Earlier file-storage source smokes had AUTH_REQUIRED and remain auth-only evidence;
the neutral targeted eval made zero GitHits calls and remains separate evidence.

After separately authorized publication and a full handoff, reorient the hosted
repository on current main, released artifact version and consumer lockfile. Use
its existing dependency-bump workflow; update manifest/lockfile without copying
package-owned alias logic. Acceptance: intended artifact resolves, consumer checks
pass and, after separate deployment approval, authenticated paired metadata/search
and forwarded list/read/grep verify alias parity against the intended deployed
backend. Revert the dependency for rollback; roll back forwarding clients before
removing backend admission. Exact artifact and future deployed state remain
unknown. No merge, release, publication, deployment or other repository edit is
authorized by this client handoff.

## Verify Gemini custom-home guidance discovery

Observed while reviewing remote init: Gemini CLI `76e4d7c0` computes global
`.gemini` and `.agents/skills` roots from `GEMINI_CLI_HOME`
([home resolver](https://github.com/google-gemini/gemini-cli/blob/76e4d7c0/packages/core/src/utils/paths.ts#L20-L26),
[storage paths](https://github.com/google-gemini/gemini-cli/blob/76e4d7c0/packages/core/src/config/storage.ts#L50-L75)).
The native settings probe follows that override. Existing guidance builders use
the OS home. This source evidence does **not** establish that Gemini excludes
the standard OS-home guidance location: other discovery paths may include it.
No missed-guidance behavior has been reproduced.

User direction on 2026-10-20: keep remote init bounded and verify whether Gemini
actually reads the standard location before changing guidance paths. First use
a disposable native Gemini environment with distinct standard/custom-home
fixtures and inspect actual skill/instruction discovery; do not change paths
from the helper's return value alone. If standard discovery still works, close
this item without a path change.

Only if a missed-guidance case is reproduced, propose the smallest consistent
correction across install/check/repair, target labels, shared-root uninstall
protection, and local startup skill updater discovery. Reuse existing host and
guidance declarations; no new framework or persistent setting is proposed.
Acceptance for any verified correction: native discovery works, reruns are
idempotent, project guidance stays unchanged, updater/uninstall touch only
eligible owned files, and retained hosts' shared guidance is preserved. Do not
delete existing OS-home guidance merely because an override is present.
