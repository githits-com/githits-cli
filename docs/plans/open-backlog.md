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
to remove the keyword-hint promise and refer to classified statements, then run
`bun run plugins:generate` and `bun run plugins:check`. Public skills describe
released behavior, so this update waits for release. Acceptance: the package
skill and generated copies match the released upgrade-review output contract in
[upgrade review](../implementation/pkg-upgrade-review.md).

## Upgrade review evidence completeness

The new aggregate `changelog.statements` contract exposes per-version coverage
membership and complete pages beyond the legacy risk-item cap. Client adoption
is documented in [upgrade review](../implementation/pkg-upgrade-review.md).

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

### Single-call statement evidence

Detailed TypeScript reviews currently fetch statement pages with sequential
continuations: a warm Django review takes 7 requests and 5.5 to 6.9 seconds.
The backend plans an additive
`PackageUpgradeChangelog.evidence(selection: UpgradeEvidenceSelection! = FOCUSED)`
field. It returns `totalCount`, `matchingCount`, `coverage` and `items`, using the
existing statement types, for 1 to 30 ordered reviews in one aggregate request.
It has no offsets, no cap and no partial results. If the backend cannot deliver
a complete response, that becomes a product decision before any limit is added.

- `FOCUSED` drops only statements classified as no impact. `ACTIONABLE` keeps
  must-act statements, `IMPORTANT` adds should-know statements, and `ALL` keeps
  everything. These map one-to-one onto the existing `focused`, `actionable`,
  `important` and `all` filters. One selection applies to every review in the
  request.
- Coverage separates unassessed statements (null classification) from oversized
  unclassified ones. Both stay visible, so a partly assessed review never reads
  as clean.
- `items(detail: UpgradeEvidenceDetail! = FULL)` returns one JSON-array scalar
  without a child selection, which keeps backend memory bounded. `TEXT` matches
  today's text projection (positions, heading, source, URL, bounded text and
  context, classification tier, kind and ambiguity). `FULL` adds commits,
  `sourcePosition`, full statement and context text, confidences, model,
  formulation, and nullable classification `fix` and `security` flags (additive
  keys kept in parity fixtures; no rendering change). Clients always pass `detail` explicitly and validate every item
  with the existing statement schema; unknown keys are ignored, and missing
  required keys, wrong types or unknown enum values are protocol errors. The
  backend documents the keys in the schema and covers them with a contract test.
- Compact triage selects counts and coverage only, never `items`. Wire-selection
  tests assert this for compact and detailed views, including the `detail`
  value for text and JSON views.
- `riskCoverage` and `migrationGuides` remain sibling fields. Legacy statement
  fields are unchanged.

Client adoption replaces the `changelog.statements` page loop and the per-package
continuations in TypeScript and in the public API. Rust already makes one public
aggregate request. Statement evidence reaches it when the public API adds its
planned statement selection on top of this field.
Measured development envelope for detailed JSON (statement items only):

| Range | `all` | `focused` |
| --- | --- | --- |
| Django 3.2 to 5.2.1 | 1,376 items, 1.06 MB | 600 items, 485 KB |
| Biome 2.4.2 to 2.4.15 | 875 items, 820 KB | 8 items, 6 KB |

With full item arrays, security and dependency issues, the estimated full
response for 30 identical Django reviews is 38.6 MB under `all` and 21.2 MB
under `focused` (Biome: 31.4 MB and 7.0 MB). One Django review is about 1.3 MB.
No fixed byte maximum applies while statements carry full text.

Acceptance:

- One request per review batch in every host, compared with the 7-request
  Django baseline.
- A rich 30-review response under `all` completes inside the existing timeout
  chain, with backend memory verified by the backend plan. A development
  prototype of the scalar served three overlapping 30-review Django `all`
  requests at 1,881 to 1,904 MiB of 2,048 MiB; real application qualification
  is still required.
- Consumers decode it: the TypeScript CLI and local MCP, the public API relay,
  and the Rust CLI and MCP each complete a 30-review `all` request within the
  timeout chain, with peak memory measured. The hosted MCP server's result
  handling is verified with the same request.
- Compact and text views stay small because they never select full text or
  items beyond their view.

Start once the field exists in the development backend.

## MCP upgrade-review package coordinates

`pkg_upgrade_review` still accepts structured package and version fields for
single and batch requests. Decide whether one compact package input using the
CLI's existing `@current..target` syntax improves both MCP call shapes. A change
needs a product decision on the input and migration, equivalent single and batch
normalization, and actionable errors for invalid endpoints. The MCP schema owns
the input contract. See the [current tool arguments](../implementation/tools.md#current-tools).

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
