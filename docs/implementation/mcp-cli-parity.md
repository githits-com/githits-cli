# MCP ↔ CLI Parity

## Purpose

Users and agents should be able to cross the surface boundary without
learning a new request or error contract. Parameter names can differ per
surface convention. Shared request defaults and structured error code,
retryability, and non-remediation details are aligned; documented
surface-specific defaults plus host-owned recovery prose and actions remain
surface-native exceptions.
Human/agent default rendering may differ from JSON envelopes: MCP tools
default to compact `text` where available, while CLI has human
terminal output and `--json`. Structured parity is enforced through CLI
`--json` and MCP `format: "json"`. Package overview text shares the same effective
assessment and uncertainty facts; it does not require a surface-specific manual
analysis command to obtain the verdict.

Smoke coverage runs through `scripts/mcp-smoke.ts` and `scripts/cli-smoke.ts`.
The default `bun run smoke:mcp` and `bun run smoke:cli` commands launch source
through `bun run dev`, verify unauthenticated behavior, and use inherited local
credentials for the live corpus when available. The MCP invariants live in
`packages/mcp/src/smoke-test.ts` and are exported as
`@githits/mcp/smoke-test` so remote MCP servers can reuse the same validation.

PR CI also runs `bun run smoke:cli:built` and `bun run smoke:mcp:built` after
both public package builds. Their Bun harnesses launch the product as
`node <absolute dist/cli.js>` using argument vectors, never shell command
strings. These modes remove token variables, select isolated file auth and
config roots, disable advisory update checks, and point GitHits service URLs at
reserved `.invalid` hosts. CLI built smoke verifies the exact top-level command
set from root help plus JSON/terminal auth behavior. MCP built smoke lists tools,
exercises the static `quick_start` guide, probes unauthenticated behavior, and
requires the exact stable `EXPECTED_MCP_TOOLS` cohort, including `research`.
A separate session launched with the hidden `--experimental-tools` override
must expose the same stable inventory, since no local experiment is registered.
One CI step applies a combined two-minute timeout and logs
each harness timing summary and selected launch vector.

The suites intentionally avoid exact-output snapshots because backend ranking
and release metadata can change. They assert durable UX invariants instead:
server/command startup, registered commands and tools, auth handling, compact
default text, parseable JSON opt-in, MCP-native hints, CLI terminal affordances,
and JSON envelope shape. When adding or changing a dual-surface tool, update the
shared MCP smoke runner and CLI smoke script if the covered UX contract changes.

The dual-surface tools today are:

- `get_example` ↔ `githits example`
- `search` ↔ `githits search`
- `search_status` ↔ `githits search-status`
- `list` ↔ `githits list`
- `read` with a path ↔ `githits read <target> <path>` (legacy `code read` retained)
- `grep` ↔ `githits grep`
- `pkg_info` ↔ `githits pkg info`
- `pkg_vulns` ↔ `githits pkg vulns`
- `pkg_deps` ↔ `githits pkg deps`
- `pkg_changelog` ↔ `githits pkg changelog`
- `pkg_upgrade_review` ↔ `githits pkg upgrade-review`
- `read` without a path ↔ `githits read <target>` (legacy `docs read` retained)
- `resolve_target` ↔ `githits resolve` *(stable public MCP and CLI)*
- `code_diff` ↔ `githits code diff` *(stable public MCP and CLI)*

Example success envelopes retain identical JSON keys (`result`, optional
`solution_id`), while their Markdown deliberately uses each surface's source-read
syntax. CLI explicitly requests `source_format: "cli"`; MCP requests `"mcp"`.
Neither surface reconstructs backend references. Text-only CLI sanitization removes
terminal controls; JSON preserves the response bytes. MCP text retains its trailing
`solution_id` line. The frozen example contract and real read-handler replay tests
cover source calls, quoting, exact revisions, paths, and line bounds.

The retained `githits code grep` command is a CLI-only compatibility surface;
it has no exact MCP alias and keeps its legacy source-only controls.

The local smoke runners execute these cohorts independently in source and
built modes. CLI legacy opt-in runs use a temporary `tools = true` config and
the MCP legacy opt-in registration run uses the hidden session override; both
must match the stable cohort. Scoped temporary roots preserve inherited environment
credentials but do not copy host file-auth state; authenticated live
validation is conditional and skips with `AUTH_REQUIRED` when unavailable.
The shared `@githits/mcp/smoke-test` (also used against hosted MCP) checks the
`research` inventory, guide and request validation without requesting an answer,
so it spends no daily allowance. The local `scripts/mcp-smoke.ts` research
registration and live calls give the MCP SDK the 250-second agentic-ask budget.
The SDK's 60-second default can otherwise cancel a valid long-running research
reply before the service's own deadline. This allowance applies only to those
smoke calls; other calls and production service budgets are unchanged.

### Phase 3 evaluation record

Claude and Codex each completed the experimental-resolution-follow-up,
experimental-code-diff, and `express-router` regression workloads successfully.
All six runs rated the usefulness of the result as helped: Claude rated the
three workloads high/high/high, and Codex rated them medium/high/high. The
execution gate is complete with the following findings, not issue-free status:
both agents received zero fuzzy candidates for `lodahs` from `resolve_target`;
stable `code_read` indexing retries exceeded the estimate before succeeding
later; and the removed-package security error was ambiguous. These are
external/backend findings, with no client-side fuzzy fallback or other client
claim of resolution. No feedback was submitted. The local `code_diff` text-v1
patch preview truncation was fixed to mark the 320-byte display bound and point
to JSON for the full returned patch, while preserving backend omission limits.

Targeted post-fix `experimental-code-diff` reruns then succeeded for Claude in
59.4s and Codex in 42.2s. Both rated usefulness as helped with high confidence;
each reported zero `toolIssues` and zero `instructionIssues`. This validates
the bounded-preview and JSON recovery guidance fix. It does not change or claim
to resolve the external/backend findings above.

The final instruction compaction reduced the enabled experimental block from
1,650 characters / 245 words to 861 characters / 116 words while retaining the
exact disabled baseline. Claude and Codex then reran both experimental workloads
and the `express-router` regression; all six succeeded and rated usefulness as
helped with high confidence. Claude exposed one schema UX gap by trying brace
expansion in `path_glob`; the field now states the supported single-glob grammar.
A focused Claude rerun then completed CodeDiff in two calls with zero tool or
instruction issues. The resolution/security-holder findings above remained and
are still classified as external/backend behavior rather than compaction
regressions.

The 0.10.0 release-readiness rerun on 2026-08-19 repeated all three workloads
for both agents. All six succeeded and rated GitHits as helpful; Claude reported
high confidence for all three, while Codex reported medium/high/high. Both
`code_diff` runs and both stable `express-router` regressions completed without
tool or instruction findings. The resolution workload reproduced the known
zero-candidate and opaque security-holder errors. Codex additionally observed
that the removed `npm:lodahs@0.0.1-security` source coordinate was unavailable
and symbol search did not find `chunk` even though `code_files`/`code_read`
located it. These remain package/source backend findings: the client preserves
the typed evidence and does not invent fuzzy fallbacks, removed-package
semantics, or symbol matches. Fixing them requires backend ownership and is not
part of the local experimental-tool release.

### Increment 5C production replay (2026-08-31)

Authenticated source CLI and local MCP smoke passed after PkgSeer deployed
candidate `nameSimilarity` and package-scoped certified-artifact
`codeAvailable`. Both surfaces returned `npm:lodash` for `lodahs` with
`nameSimilarity` approximately `0.400000006` and `npm:lodash-es` at
`0.333333343`; verbose human output rendered 40% and 33% plus the coarse
lexical-support qualification, while default text omitted both. Both modes kept
positive indexed-snapshot labels without rendering negative availability or a
trailing readiness disclaimer. `loadsh` kept `npm:lodash` first at 27%
while later candidates carried 40% and 63%, confirming that the client preserves
backend order rather than reranking by lexical similarity. Its MEDIUM result
remained non-actionable under the unchanged confidence/security gate.

The production CLI/MCP matrix also covered:

- typo `expres` -> MEDIUM `npm:express`, and an artificial unique missing name
  -> the normal empty result;
- `codex` with package and repository preferences -> repository best in both,
  with preference changing candidate order only;
- Maven/package `guava` -> `maven:com.google.guava:guava`, ahead of the former
  `com.github.ben-manes.caffeine:guava` displacement;
- `ua-parser-js` and `event-stream` -> current exact package candidates with
  `CLEAR` latest-version malicious status despite their historical malicious
  releases;
- npm-scoped `lodahs` and `loadsh` -> no `npm:lodahs` or `npm:loadsh` removed
  registry-security identities in either candidate list, so no continuation to
  those identities was exposed;
- repository aliases `angularjs` -> `github:angular/angular.js` and `reactjs` ->
  `github:react/react` without client alias synthesis.

Finally, `code files npm:lodash --json` resolved and served commit
`4f0b76e2eca13de1c1fe8b4305abc1f7d63f4b86` with `freshness: current`. That code
command response, not resolver `codeAvailable`, establishes the exact served
artifact.

After the compact-output revision, authenticated source CLI smoke passed all 93
stable and experimental steps, including default, verbose, and JSON resolution.
Source MCP smoke stopped before its resolver cohort because the unrelated stable
`get_example` call exceeded MCP's fixed 60-second timeout; the same production
call took 118-174 seconds in the successful CLI run. Direct authenticated MCP
default, verbose, and JSON resolution passed. Targeted Claude and Codex resolver
evaluations both continued into code tools and completed successfully without
interpreting omitted availability evidence as a follow-up prohibition.

Targeted local-server agent evaluation then ran the experimental resolution and
stable `express-router` workloads with both Claude and Codex. All four workloads
succeeded without CLI fallback or instruction findings. Claude rated both high;
Codex rated resolution medium and `express-router` high. Codex made one
recoverable repository-path miss before reading the indexed package path, which
does not concern resolver evidence. Claude's suggestion to surface the removed
`npm:lodahs` identity was rejected because registry-security-removed identities
must remain undiscoverable and non-actionable. Its concern about a non-ambiguous
MEDIUM result was also rejected: ambiguity describes whether multiple candidates
compete, while confidence and malicious status independently control
continuation. Package-detail and semantic-search observations were
outside this client delta and both agents recovered without resolver changes.

Registration smoke checks that feedback is absent and removed invocations fail
as unknown tools/commands. MCP tools must advertise their actual effects: `get_example` and `research` are stateful; retrieval tools remain read-only. See `mcp-tool-annotations.md`.

One deliberate exception: `search_status` does not echo the original
structured request because the backend follow-up endpoint does not
expose the caller's original targets or filters.

Unified `search` evidence is not an exception. Core decoding carries structural
`repositoryEvidence` through the shared response projection for CLI `--json`
and MCP `format: "json"`, including independent null branches. Legacy locator
ranges and title highlights remain. Hit summary, summary highlights, content
safety, and compatibility `focusedSource` are omitted from both text and JSON.
Initial and stored results share the same path. The v31 fields preserve named
BM25 fields, independent matched source, and crawled documentation previews;
unknown/null evidence is never coerced to an empty list or inferred source proof.

CLI and MCP text render the same enclosing declarations, inclusive ranges, and
literal numbered source lines. The header keeps producer target attribution,
target-relative paths and matched source range. Per-hit read commands are omitted
from both text surfaces. JSON retains the backend-selected read action; CLI and
MCP use the same structured `followUp` syntax and cap policy.
Hits with repository evidence but no matched source show a single `candidate`
header with the preferred target-relative file path and its inspection window
when supplied. The read action remains independent of this location. For bare identifier queries, the
header checks literal query fragments against contributing indexed fields.
A path term is visible only when the indexed and displayed paths agree;
otherwise it names known fields. Neither the range nor the visible fragments
assert an exact backend match. Candidate scope blocks stay out of the body.
A definition that contains the
candidate window in the displayed file adds its kind and qualified name to the
same header. Other code candidates retain their title, including path-only hits.
Path-only repository documents omit the heading. Older hits without repository
evidence use `Source not shown.`.
A present matched snippet always survives regardless of
provenance. Both text and JSON callers omit the unused compatibility selection.
Title highlights use grapheme offsets against the original title before
qualification and wrapping. Crawled previews use grapheme offsets before
heading trimming and wrapping. The MCP text read footer uses the same
300-line cap as JSON. Only evidence from the selected file centers the window.
Otherwise it starts at the producer's first line. When the window omits part of
the selection, the footer gives replacement `start_line` and `end_line`
arguments for earlier and later lines of the same read. CLI text preserves
the full producer range.
Color is optional and the `>` match gutter
retains meaning in plain text. Source grapheme highlights, whole-line omissions,
inline crops, missing source, and truncated scope chains have the same semantics
on both surfaces.

The single structured `followUp` remains MCP syntax and cap policy in both JSON
outputs. Backend `readTarget` chooses identity/path/selector/bounds; presentation
only quotes and narrows explicit path ranges around existing evidence. The
300-line cap never changes true structured metadata, and pathless docs bounds
remain uncapped. Search success and nested status/interim JSON use explicit
projections, excluding all internal descriptor keys. Old custom providers may
omit new search/read metadata; their actions become unavailable rather than
reconstructed. Docs inventory still uses its required opaque string, and unified
list retains its existing structured action and null/omission behavior.

## Rule IDs

Rule IDs are cited from parity tests in file header comments so the
test suite anchors the doc.

### `PARITY-NAMING`

- **MCP arguments** use `snake_case`. They are the wire contract agents
  see; the JSON-schema description is the primary UX.
- **CLI flags** use `--kebab-case`. They are the user-facing surface.
  `allow_partial_results` maps to CLI `--allow-partial` (true) and
  `--no-allow-partial` (false), preserving the shared default true.
  `search_status.wait_timeout_ms` maps to `search-status --wait <ms>`;
  both default to the shared 30-second bounded wait.
- **Public enum values** are lowercase strings on both surfaces
  (`production`, `test`, `summary`, `all`).
- **Service coercion** from lowercase enum values to the internal
  request enums lives in `packages/mcp/src/shared/code-navigation.ts`
  (`toFileIntent`, `toSymbolKind`, `toSymbolCategory`).

### `PARITY-DEFAULTS`

- Cross-tool defaults such as `DEFAULT_WAIT_TIMEOUT_MS` live in
  `packages/mcp/src/shared/code-navigation-defaults.ts`. Tool-local defaults
  may live in that module or in the tool's shared request builder; both
  surfaces must use the same definition.
- Keep defaulting in the shared request builder rather than either surface, so
  both surfaces apply defaults under the same conditions.
- The `code_diff` pair is a deliberate explicit-default exception:
  CLI `githits code diff` defaults to patch output while MCP `code_diff`
  defaults to `name-status` inventory. Parity tests select the same explicit
  view and request JSON on both surfaces before comparing service params or
  success envelopes. `resolve_target` keeps its shared limit and detailed
  selection defaults.

### `PARITY-EXPLICIT-CALLS`

- `resolve_target` and `code_diff` are stable CLI/public-MCP pairs, included in
  definitions, descriptors, smoke inventories and public exports. Hosted
  availability follows package release, dependency adoption and deployment.
  `research` is likewise a stable CLI/public-MCP pair (`githits research`).
- Equivalent explicit calls must normalize to identical service params. CLI
  comma-separated registries and MCP registry arrays, CLI repeated intent
  hints and MCP hint arrays, CLI target/range syntax and MCP target/endpoints,
  and surface-specific field names are compared after the shared request
  builders normalize them.
- Explicit JSON success payloads and mapped service-error envelopes must be
  deeply equal. Invalid caller input keeps the stable classification and
  envelope shape; surface-native validation prose is allowed where the CLI
  names a command/flag and MCP names a tool/argument.
- Resolve text uses the same backend-ordered target list and contiguous grouping
  helper on both surfaces. JSON preserves that list without regrouping, marks
  direct versus relation-only entries, and exposes backend relation truncation.
  A shared group evidence plan keeps metrics on each target line: packages own
  downloads/license, repositories own stars/code, sites own docs, and package
  rows retain projected fallbacks when the corresponding related target is
  absent. All additional identities use one `Related targets:` heading.
  Related malicious-package warnings are member-local and do not block the
  matched best target's otherwise safe continuation.
- The shared resolve request boundary recognizes already-canonical package and
  GitHub repository strings through the same compact parser used by downstream
  tools. Both surfaces return the same `INVALID_ARGUMENT` guidance without a
  resolver service call; human-friendly names that the parser does not accept
  continue through normal resolution.
- Text rendering, agent-specific descriptions, and the deliberate default
  view divergence are not parity targets. The MCP default is compact
  `text-v1`. Both resolve text renderers nevertheless use the same pure
  actionability rule: only a non-ambiguous `EXACT`/`HIGH` best result whose
  matching candidate has `CLEAR` or `NOT_APPLICABLE` latest-version
  malicious-content status can emit a direct canonical next action. Site
  `docsAvailable: false` is readiness, not a search prohibition: both surfaces
  show `docs: crawled on demand` and retain normal continuation.
  On-demand preparation remains backend search behavior; resolution never claims
  a crawl was queued or is preparing. Best identity, confidence, candidate order
  and ambiguity are preserved; no other product is substituted. `AFFECTED`,
  `UNKNOWN`, missing, and future statuses fail closed. `MEDIUM`/`LOW` results
  remain unconfirmed under that rule, while every non-empty list uses the neutral
  `Targets:` heading. Empty results point to spelling or filters rather than
  ranking-only context. Text omits actionable status lines and renders concise
  warnings only for non-actionable evidence; CLI warnings are red while MCP text
  remains ANSI-free. Both text surfaces omit lexical evidence by default;
  CLI `--verbose` and MCP `verbose: true` render nullable `nameSimilarity` as a
  whole percentage and explain that it is coarse lexical support while candidate
  order follows broader backend policy. JSON preserves the numeric fraction.
  Both label positive `codeAvailable` as an indexed package or repository
  snapshot at the candidate's scope. False code availability and its counts are
  omitted because they do not decide whether a later code command can resolve
  and serve a commit SHA; JSON remains lossless.
  `code_diff` patch previews are bounded at 320 UTF-8 bytes, label each affected
  file, and emit one aggregate `Next:` recovery, while
  `format: "json"` returns the full patch returned by the backend subject to
  backend limits and content coverage. Parity uses `format: "json"`
  explicitly.

### `PARITY-REQUEST`

- Request construction for a dual-surface tool routes through a single
  shared helper at `packages/mcp/src/shared/<tool>-request.ts`. The helper fills in
  defaults and translates user-facing sentinel values into wire-level
  equivalents.
- Cross-tool helpers (error classification, target resolution) live in
  `packages/mcp/src/shared/` without a tool-name prefix.

### `PARITY-JSON-KEYS`

- Successful CLI `--json` and MCP `format: "json"` payloads, parsed as JSON,
  must `deepEqual` for equivalent inputs. Error parity follows
  `PARITY-ERROR-ENVELOPE`, including its surface-native action exception.
- String-equal is explicitly not the contract. Key ordering,
  whitespace, and trailing newlines are free.
- **No leading-underscore keys.** `warning`, `hint`, and all other
  status fields are plain.
- Empty arrays and default-valued scalars are omitted in favour of
  field absence wherever that does not change agent semantics.
- Initial unified `search` responses include the full compiled request
  echo. Follow-up `search_status` responses intentionally omit that
  echo and return only backend-known fields:
  `{completed, searchRef?, progress?, result?}`.
- Unified `search` permits partial results by default (`allowPartialResults: true`).
  CLI `--no-allow-partial` and MCP `allow_partial_results: false` require atomic
  evidence across runnable pairs; `--allow-partial` remains accepted. An incomplete
  response can carry `results` plus `searchRef`; backend `partialResults` remains
  authoritative. The compact initial query echo omits default true and preserves explicit false.
- Completed empty search JSON retains zero-result source/target context;
  healthy source status remains suppressed for non-empty success. Text advice
  is renderer-only and never replaces structured JSON.

### Search output parity

CLI human `search` / `search-status` and MCP `search` / `search_status` default
`text-v1` use one shared formatter. The presentation model owns target groups,
readiness, trust limits, and action selection; the text renderer owns wording,
wrapping, hit anatomy, and ordering. Callers provide ANSI enablement,
surface-native action syntax, and an optional output width. CLI supplies its
current terminal width; MCP uses the formatter's 80-column default. The order is
one plain outcome sentence counting each returned kind once, without lifecycle,
readiness fractions or pagination; shared `Sources:` rows for searched evidence,
then `Preparing:` rows for actual work before ranked hits. Known repository rows
use an 8-character display SHA, optional independent date and historical ref.
Target/source limitations remain attributed. Backend partialResults gets a short
full-request warning only when those rows do not explain the missing scope.
Terminal and unknown states retain explicit prose; active work gets a notice
only when otherwise unexplained. Empty active output says `No results available
yet.`; empty continuation pages say `No results on this page.`

Target rows keep deterministic `commit`/`using`, `searched`,
`indexing`, terminal/unavailable, `available`, `indexed`, and constraint segments;
exact terminal reasons remain lane-readable, and a target gets at most one
inline `Fix:` or replayable `Try:` line. Site suggestions and indexed alternatives
remain attached to their target and are never selected automatically.
For search and status result rows, retries prefer replayable indexed refs. Suggested refs
may need indexing and have a separate display limit and count. A ref present
in both lists counts only as indexed. If only suggestions exist, the
replayable target carries the indexing caveat. JSON keeps both original lists.
Hard errors follow the separate [ref correction policy](version-ref-error-recovery.md).

`evidenceNotice` remains exact in JSON and is not rendered as a generic
mutable-evidence slogan. Concrete stale, provisional, pending, and coverage
facts remain grouped under targets; parser/query and structured-constraint facts
appear once below the outcome. Promoted lifecycle warning prose, raw reason
codes, indexing references, and opaque evidence text stay out of default text.
Reissuing the same search is valid and waits on the same underlying work; text
does not emit negative repeat or poll policy directives.

Search and grep share optional `Read:`, `More results:` and `Follow-up:` footers
in that order. Search offers one exact read example, including healthy completed
results; grep offers file/page templates after matches. MCP actions use native
`read`, `search_status` and argument syntax; CLI actions use `githits` commands.
A status reference appears once under Follow-up. With usable hits, reading is
first and waiting conditional; stopped references never poll. Pagination repeats
the original search with its exact offset or grep with its opaque cursor,
preserving original controls. Search status cannot paginate. ANSI changes only
emphasis; widths can differ. See [snapshot presentation](search-snapshot-presentation.md#concise-search-and-grep-headers-and-footers)
for zero-page, limitation and continuation rules. JSON remains unchanged.

Documentation JSON retains `docsReadTarget`, compatible `pageId`, and provenance
`sourceUrl`. Search/status JSON follow-ups consume the backend `ReadTarget`
directly; an absent descriptor records unavailable guidance in JSON. Search
text uses the page target in the header. Docs inventory maps target-only
descriptors into its existing required `docsReadTarget`
string. MCP and CLI preserve URL or ID bytes and separate selectors. Hosted
HTTP(S) locators address mutable current content; repository locators remain
snapshot-addressed.

CLI `--json` output and MCP `format: "json"` output remain the structured parity
boundary: every
result-bearing initial payload and stored `search_status.result` carries the
backend's exact `partialResults: boolean`, including both `false` and `true`;
payloads with no result snapshot omit that field. Full `warnings[]`, source
diagnostics, evidence notices, reason codes, references, and alternative lists
remain available in JSON even when MCP text classifies or bounds them for
readability. The shared JSON parity tests compare these envelopes deeply.
Search JSON `followUp` retains MCP syntax/caps on both surfaces; text uses
surface-native read and pagination syntax and optional ANSI.

### `PARITY-ERROR-ENVELOPE`

- Explicit JSON error results on both surfaces carry
  `{ error: string, code: MappedErrorCode, retryable?: boolean, details?: object }`.
  Default/text MCP failures return readable text with `isError: true`, just as
  CLI human mode renders an explanation instead of a serialized envelope.
- `code` is mandatory. `UNKNOWN` is a last resort — named errors from the
  GitHits API, code-navigation, and package-intelligence clients map to a
  specific code. API rate-limit metadata is preserved in `details` when
  available. The classifiers are covered in
  `packages/mcp/src/shared/*-error-map.test.ts`; those tests are the enforcement
  mechanism, not a convention.
- MCP callers parsing `content[0].text` must request `format: "json"` on errors
  as well as successes. That mode retains the same envelope shape and structured
  data as CLI `--json`. Package-produced early validation, local Research and
  pre-handler service-provider failures respect the selected format. SDK schema
  validation still returns SDK-authored text before tool handlers; direct
  CallableTool schema parsing keeps its existing exception contract. Client-owned validation messages and path-recovery
  `details.action` are deliberately surface-native: MCP names MCP
  tools/arguments, while CLI JSON names CLI commands/options. Shared request
  builders use natural, surface-neutral prose for semantic validation labels;
  CLI request adapters translate those phrases to flags and CLI syntax, while
  MCP preserves the neutral wording. Changes to either adapter or the shared
  prose must update the corresponding exact assertions and parity tests.
  Terms acceptance is a deliberate host-owned exception: core mapping retains
  neutral `code`, `retryable`, `termsUrl`, and `acceptanceUrl` data; local CLI
  and local stdio MCP add the `githits settings terms accept` command, while
  hosted MCP defaults to an `acceptanceUrl` action. Browser services that
  throw the exported `TermsAcceptanceRequiredError` get the same canonical URL
  remediation, while an arbitrary `Error` remains `UNKNOWN` at that boundary.
  These host-native recovery fields and prose are tested exceptions; they do
  not weaken the shared structured envelope.
- Backend error messages, hints, indexing estimates, available versions/refs,
  and suggested refs are preserved when supplied. Clients do not replace
  specific backend guidance or synthesize target candidates.
- Repository-provider throttling retains `RATE_LIMITED`, `retryable`, and safe
  `details`: `rateLimitScope`, `tokenSource` (`app`, `user`, `supabase_user`),
  `retryAfterMs`, `retryAfterSeconds`, `repoUrl` when known, and `gitRef`
  (including null before source selection). Core's shared PkgSeer error-detail
  parser owns this allowlist; service errors carry the facts and MCP/CLI
  mappers retain them in the existing envelope. Milliseconds take precedence
  over the legacy `retryAfter` seconds alias; human retry advice rounds up to
  seconds. Text includes supplied retry timing even when backend prose already
  says to retry or an action is present; generic retry wording does not hide the
  numeric delay. Text joins known timing to the error sentence before wrapping,
  omits the repeated provider sentence, and replaces the producer's generic
  `; retry after the limit resets.` clause with the concrete timing.
  A known zero delay says `Try again now.`; positive delays use
  `1 second` or plural seconds after rounding up. Application admission, operation
  and registry scopes remain distinct.
  Provider throttling takes precedence over sibling missing-source errors;
  authentication/access errors retain their classification. Otherwise the first
  string error code takes precedence over extensions containing only hints.
  CodeDiff raw-field details take precedence over ordinary non-raw siblings,
  while repository-provider throttling retains its cross-error precedence.
  No provider failure
  authorizes a permanent missing result or an automatic retry, including query
  compatibility fallbacks. HTTP 429 errors retain the same classification/facts
  from GraphQL envelopes or direct API error objects. GraphQL-envelope HTTP
  errors retain the selected error's message and facts together, with the same
  bounded, control-safe message treatment as direct HTTP details.
- Opt-in `pkg-graphql` diagnostics emit a `rate-limited` event with
  `rate_limit_scope` and `token_source`. CLI classification events retain the
  same dimensions. These events exclude repository/token identities, messages,
  headers and provider bodies. Existing nullable advisory-source and CodeDiff
  partial-root contracts remain usable while retaining their explicit failures.
- The REST-backed `example` CLI command preserves
  this envelope for generic transport/backend failures as well as typed auth
  failures. Human mode renders the same message as terminal text.

### `PARITY-SHARED-TEXT-FORMATTER`

- Unified search and `pkg_upgrade_review` terminal/MCP text rendering use one
  shared formatter; other tools may share formatter code when their output is
  useful to both humans and agents.
- Shared formatters must accept surface-specific hints so MCP never emits
  CLI-only instructions like `--verbose` or `--lifecycle all`.
- Default MCP success output should be compact `text`; programmatic
  parity tests must pass `format: "json"` explicitly.
- Unified `grep` uses the same request builder, result projection, and text
  formatter in MCP and top-level CLI. The shared text keeps exact read actions,
  coverage, and continuation visible; JSON preserves the backend result shape.
  The legacy `githits code grep` command retains its own empty-result recovery,
  terminal stderr, JSON envelope, and grep-compatible empty stdout behavior.

## Checklist for adding a new dual-surface tool

When a new tool lands with both MCP and CLI surfaces:

- [ ] Shared defaults added to `code-navigation-defaults.ts` when reused across
  tools; tool-local defaults may live in the shared request builder.
- [ ] Request builder at `packages/mcp/src/shared/<tool>-request.ts`. Both surfaces
  import it.
- [ ] Error classifier reused (`mapCodeNavigationError` /
  `mapPackageIntelligenceError`). Add new `MappedErrorCode` variants
  only when a genuinely new error class exists; cover the new branch
  in the table test.
- [ ] Response builder at `packages/mcp/src/shared/<tool>-response.ts` emitting the
  shared success and error envelopes. JSON shape matches
  `PARITY-JSON-KEYS` rules.
- [ ] Parity test at `src/tools/<tool>-parity.test.ts` that cites the
  rule IDs it enforces (in a file header comment). Covers at minimum:
  successful query, zero-result, two error codes.
- [ ] For config-gated local-only pairs, add explicit service-param, JSON
  success, mapped-error, and invalid-input shape coverage without adding the
  tool to public or smoke inventories.
- [ ] MCP tool description mirrored across every shipped MCP surface
  before public release.
- [ ] Tool name added to `EXPECTED_MCP_TOOLS` in
  `packages/mcp/src/smoke-test.ts` so registration-only built smoke requires it.
- [ ] Corresponding top-level CLI command added to
  `EXPECTED_TOP_LEVEL_COMMANDS` in `scripts/cli-smoke.ts`, when applicable.

## Non-goals

- **Forcing identical default prose for tools without an intentionally shared
  formatter.** Unified search and `pkg_upgrade_review` deliberately share
  wording, hierarchy, and wrapping; other CLI terminal output and MCP text
  remain related products whose hints can be surface-native.
- **Shared MCP description copy.** Each tool's description targets a
  different decision the agent is making. Copy is not reusable.

## Related files

| File | Role |
|---|---|
| `packages/mcp/src/shared/code-navigation-defaults.ts` | Shared code-navigation defaults and cross-tool wait constants. |
| `packages/mcp/src/shared/code-navigation-error-map.ts` | `mapCodeNavigationError` classifier and code-navigation taxonomy. |
| `packages/mcp/src/shared/mapped-error.ts` | Transport-neutral `MappedError`, `MappedErrorCode`, and `MappedErrorDetails` contracts shared by all error mappers. |
| `packages/core-internal/src/shared/pkgseer-graphql.ts` | Low-level authenticated package/source POST helper shared by the service clients. |
| `packages/core-internal/src/shared/pkgseer-registry.ts` | Registry taxonomy (registry union type + lowercase↔uppercase converters). |
| `packages/mcp/src/shared/unified-search-request.ts` | Shared request builder for unified `search`; trims the query, adapts CLI structured flags, and applies defaulting. |
| `packages/mcp/src/shared/unified-search-response.ts` | Shared JSON envelope builders for unified `search` and follow-up `search_status`. |
| `packages/mcp/src/shared/package-summary-request.ts` | Shared request builder for `pkg_info`. |
| `packages/mcp/src/shared/package-summary-response.ts` | Lean JSON envelope builder and shared text/terminal formatter for `pkg_info`. |
| `packages/mcp/src/shared/package-vulnerabilities-request.ts` | Shared request builder for `pkg_vulns`. |
| `packages/mcp/src/shared/package-vulnerabilities-response.ts` | Lean JSON envelope builder and shared text/terminal formatter for `pkg_vulns`. |
| `packages/mcp/src/shared/package-dependencies-request.ts` | Shared request builder for `pkg_deps`. |
| `packages/mcp/src/shared/package-dependencies-response.ts` | Lean JSON envelope builder and shared text/terminal formatter for `pkg_deps`. |
| `packages/mcp/src/shared/package-changelog-request.ts` | Shared request builder for `pkg_changelog`. |
| `packages/mcp/src/shared/package-changelog-response.ts` | JSON envelope builder and shared text/terminal formatter for `pkg_changelog`. |
| `packages/mcp/src/shared/list-request.ts` | Shared request builder for unified `list`. |
| `packages/mcp/src/shared/list-response.ts` | Lossless selected-field JSON projection for unified `list`. |
| `packages/mcp/src/shared/list-text.ts` | Shared token-efficient CLI/MCP path formatter. |
| `packages/mcp/src/shared/read-file-request.ts` | Shared request builder for `read`. |
| `packages/mcp/src/shared/read-file-response.ts` | JSON envelope builder for `read`. Normalises envelope key to `path` (not `filePath`) for exact-file follow-ups. |
| `packages/mcp/src/shared/grep-request.ts` | Shared request builder for unified `grep`, used by MCP and top-level CLI. |
| `packages/mcp/src/shared/grep-response.ts` | Schema-validating result projection for unified `grep`. |
| `packages/mcp/src/shared/grep-error-map.ts` | Error classification for the unified `grep` tool and CLI command. |
| `packages/mcp/src/shared/grep-text.ts` | Shared mixed-source text formatter for unified `grep`. |
| `packages/core-internal/src/services/grep-service.ts` | Transport-neutral `GrepService` implementation for one `Query.grep` page. |
| `packages/mcp/src/tools/tool-services.ts` | Required service boundary for the stable MCP tool provider, including `grepService`. |
| `packages/mcp/src/shared/grep-repo-request.ts` | Legacy CLI `githits code grep` request builder; `GREP_REPO_PATTERN_NOTE` feeds that command's help only. |
| `packages/mcp/src/shared/grep-repo-response.ts` / `grep-repo-text.ts` | Legacy CLI `githits code grep` result envelope and formatter. |
| `packages/mcp/src/shared/list-files-request.ts` / `list-files-response.ts` | Legacy grouped CLI file-list compatibility helpers. |
| `packages/mcp/src/shared/list-package-docs-request.ts` / `list-package-docs-response.ts` | Legacy grouped CLI documentation-list compatibility helpers. |
| `packages/mcp/src/shared/read-package-doc-request.ts` / `read-package-doc-response.ts` | Shared request and envelope for `read`. |
| `packages/mcp/src/shared/code-navigation-error-map.ts` | Maps errors for search, read, CodeDiff, and legacy code-navigation commands; its update-required helper is also reused by grep, list, and package mappers. |
| `packages/mcp/src/shared/package-intelligence-error-map.ts` | `mapPackageIntelligenceError` classifier using the shared `MappedError` contract. |
| `packages/core-internal/src/services/promote-version-not-found.ts` | Shared helper that promotes generic backend errors with "no matching version" messages into typed `VERSION_NOT_FOUND`. |
| `packages/mcp/src/tools/code-navigation-shared.ts` | Compact-string target parsing retained by the MCP `read` code branch and legacy code navigation; `search`, `list`, and `grep` use transport-neutral request boundaries. |
| `packages/mcp/src/tools/search.ts` | MCP tool definition for unified `search`. |
| `packages/mcp/src/tools/search-status.ts` | MCP tool definition for `search_status`. |
| `packages/mcp/src/tools/package-summary.ts` | MCP tool definition for `pkg_info`. |
| `packages/mcp/src/tools/package-vulnerabilities.ts` | MCP tool definition for `pkg_vulns`. |
| `packages/mcp/src/tools/package-dependencies.ts` | MCP tool definition for `pkg_deps`. |
| `packages/mcp/src/tools/package-changelog.ts` | MCP tool definition for `pkg_changelog`. |
| `packages/mcp/src/tools/list.ts` | Stable MCP tool definition for unified `list`. |
| `packages/mcp/src/tools/read-file.ts` | Code branch of unified `read`; `tools/read.ts` owns the advertised definition. |
| `packages/mcp/src/tools/grep.ts` | Stable MCP tool definition for unified `grep`. |
| `src/commands/search.ts` | Top-level CLI commands for unified `search` and `search-status`. |
| `src/commands/list.ts` | Top-level CLI `list` command sharing its contract and formatter with MCP. |
| `src/commands/grep.ts` | Top-level CLI `grep` command sharing its contract and formatter with MCP. |
| `src/commands/pkg/info.ts` / `vulns.ts` / `deps.ts` / `changelog.ts` | CLI commands for the `pkg` group. |
| `src/commands/code/files.ts` / `read.ts` / `grep.ts` | Legacy CLI commands for the `code` group. |
| `src/commands/docs/list.ts` / `read.ts` | CLI commands for the `docs` group. |
| `scripts/cli-smoke.ts` | Live CLI/MCP JSON-shape parity fixtures for unified `grep`, including package and site `list`. |

## Per-tool notes

### `pkg_info`

- **Permissive MCP schema + in-handler validation.**
  Both surfaces use `parsePackageSpec` and `buildPackageSummaryParams`.
  MCP accepts a string `target` or a nonempty `targets` array of those strings.
  An empty array is equivalent to omission. Domain errors use the shared
  mapped envelope. The SDK rejects non-string target values.
- **Version selection.** Both surfaces accept an exact release or numeric
  prefix in the existing target and preserve typed version suggestions.
  `requestedVersion` carries the explicit selector. `version` and
  `publishedAt` identify the backend-selected release. The observed pointer
  appears as `latestVersion` and `latestVersionPublishedAt`. The shared
  formatter explains the returned `registryLatestDifference`. A concrete
  selected release is required for a successful response.
  The shared formatter also owns the release-versus-history text semantics:
  `vulnerabilities.total` is selected-release affectedness and
  `advisoryHistory.total` is package-wide non-withdrawn, deduplicated history.
  History remains renderable when the nullable selected-release count is unavailable.
- **Unified JSON.** CLI and MCP return an ordered `results[]` for both one
  target and a batch. Every position contains the submitted `target` and its
  `info` or mapped lookup error, including version suggestions when available.
  Consumers of the previous flat JSON should read `results[0].info`. Optional
  evidence errors can accompany `info` as `fieldErrors`. CLI prints results on
  stdout and exits 1 for any failed target or throttled evidence. MCP reports
  `isError` when all targets fail. Authentication, access, client compatibility
  and unscoped failures retain the request-wide error envelope.
- **Ordered batches.** CLI repeatable `--package` and MCP `targets` inspect 1–30
  targets in one `packageInfoBatch` operation. The concrete client uses the same
  operation for a single JSON target. Every submitted position is preserved,
  including repeated targets. Detailed mode selects recent changes on
  `PackageInfoDefaultItem` and exact notes on `PackageInfoExplicitItem`. Batch
  text uses one numbered release heading per result and shows the observed
  registry latest. The core service owns release normalization and error paths.
  Existing MCP providers with only `packageSummary` can serve standalone text
  and one-entry JSON. Exact changelog calls keep their own operation.
- **Advisory coverage.** Package info reads the backend's failed or incomplete
  checks, their explanations, next steps, and any scheduled retry time. JSON
  keeps this evidence in `info.vulnerabilities.coverageGaps` when present. Text
  also offers a `pkg vulns --scope unknown` or `pkg_vulns advisory_scope="unknown"`
  call pinned to the resolved release when its assessment has unresolved advisories.
- **Package registry.** Both text surfaces add the same `Package registry` row
  after `Repository` when selected-release acquisition evidence matches the
  displayed version.
  Both JSON surfaces preserve the generic `registryRepository: {id,name,url}`
  descriptor; unknown evidence is omitted. Dependency/vulnerability JSON retain
  their shared identity descriptor without changing their text.
- **Selected release lifecycle.** All modes select
  lifecycle evidence for the selected release within the same `packageInfo`
  request. Backend classification and content-safety normalization remain
  authoritative. The service omits an independently failed lifecycle facet.
  Default text includes the selected line, status, any known
  end date and short source when upstream support is mapped. Compact text shows
  observation dates only for stale evidence. Both
  clients rely on the returned status and freshness. GraphQL requires
  `statusEvidence` on the server. A schema mismatch follows the standard
  error path without a second package lookup. Both JSON modes preserve
  `results[].info.lifecycle.upstreamSupport`, including unresolved dates, source
  claims and gaps. Omit lifecycle when support, native findings and retained
  warnings are all absent. Silence makes no health claim. Each compact JSON finding retains
  `kind`, optional non-release `scope`, publisher `reason` and `replacement`; the
  overview header provides package and selected-release identity. Replacements
  already stated in the displayed reason are not repeated. A reason of up to 320
  characters (`FULL_REASON_LIMIT`, about four wrapped lines) is kept whole; most
  registry deprecation reasons are shorter, and npm's longest common ones (tar,
  glob) are about 240. A longer reason is cut within 240 characters
  (`CUT_REASON_LIMIT`) at its last sentence end (`.`, `!` or `?` before a
  space, except after the whole words `e.g.`, `i.e.`, `etc.`, `vs.` and `cf.`
  in any case), or else at its last word boundary with `...`, and carries
  `reasonTruncated: true`; a reason with no
  space to cut at stays whole. Compact text ends a shortened reason's line with
  `Full reason: --verbose.` (MCP `verbose=true`). Retained warnings keep
  their classification and reason once, without guessed native kinds or a second
  coarse deprecation warning. Empty arrays, nulls and false safety flags are omitted;
  `contentSafety.filtered: true` accompanies filtered warning prose.
  CLI `--verbose` and MCP `verbose: true` add the publisher's full explanation,
  native scope, source authority, collection time, publisher codes and safety
  metadata in text or JSON. Both JSON modes share one lean warning shape; verbose
  expands the reason and adds nonempty source/sourceVersion/observedAt/reasonCodes
  fields. Neither mode repeats registry/name/version/category inside each finding
  or emits nulls, empty arrays or false filtering flags. These duplicate identity
  and category fields are not selected or decoded. Verbose text uses readable status labels and avoids
  repeated identity or internal enum scaffolding. A source version matching the
  header is described as the selected release; a differing authority version is
  explicit. Collection time is shown to UTC minutes; verbose JSON preserves the
  original timestamp and native field values.
  Internal lifecycle collection checks are not selected, decoded or exposed in any
  mode. They belong to backend diagnostics and can be queried directly with
  GraphQL. They do not add end-user warnings or archival claims. Only upstream support, findings,
  retained publisher warnings and their evidence appear in CLI/MCP output. Empty
  results and unavailable optional assessments are omitted in both formats, even
  with verbose enabled; silence does not establish health or checked coverage.
  Native categorical strings retain backend casing in JSON; the top-level registry
  stays lowercase. Public evidence types are available from `@githits/mcp/client`.
  Retained ambiguous warnings remain unclassified, without inventing a native kind.
  Publisher replacement names remain advice, not verified upgrade recommendations.
  Text strips terminal controls with the shared renderer; JSON preserves evidence.
  Collection time does not establish freshness. No archival finding is inferred
  from the existing GitHub archive badge.
  Authentication, access, client-update and structural errors retain whole-tool
  behavior. The target backend must expose the package overview projection
  before CLI release or hosted adoption.
- **Temporary metadata failures retain the overview.** Nullable field throttles
  in `packageInfo` on GitHub metadata, registry provenance, selected-release
  security, native advisory history and changelogs preserve the fields that
  remain readable, including lifecycle findings. Lean JSON records the affected
  fields in `githubError`, `provenanceError`, `securityError`,
  `advisoryHistoryError` and `changelogError`. Each object retains `code`, a safe
  `message`, `retryable` and the allowlisted scope, source, repository, ref and
  retry details. Compact and verbose text combine simultaneous throttles into
  one notice naming each affected field and using the largest reported retry
  delay. MCP returns the overview without `isError`. CLI prints the result and
  sets exit status 1.
  Global, authentication and malformed responses remain whole-tool errors.
  Package lookup failures in JSON carry a typed error at their position.
  An unavailable exact changelog can leave the selected release usable.
- **Vulnerability field.** Both compact text surfaces use the same `Latest:`
  or `Selected:` label for release affectedness and `Native history:` for the
  package-wide advisory count. When unresolved advisory findings exist, their
  coverage explanation includes the exact-release follow-up described above.
  CLI help routes full-history inspection to
  `githits pkg vulns <registry>:<name> --scope all`. The MCP descriptor routes it
  to `pkg_vulns` with `advisory_scope: "all"`. Both share the same overview
  layout and use their own follow-up syntax. Color-enabled CLI output uses
  non-bold cyan for repository and homepage URLs.
- **Compact versus detailed fetching.** Default text requests
  `includeVerboseFields: false`; verbose text and JSON request `true` on both
  surfaces. Native advisory count is selected in every mode. Detailed modes
  also fetch native history rows, registry latest date, version count, download
  observation date and changelog summaries. The backend's `isLatest` flag
  distinguishes latest and selected scopes in compact text. Explicit selections
  fetch the observed registry pointer in compact text and
  request the exact changelog in detailed mode. Unpinned detailed mode requests
  the three-entry selected-bound history.

### `pkg_vulns`

- **Selected release.** Both surfaces use `package-lifecycle-response.ts` for
  shared registry labels, bounded publisher text and support evidence. The
  [lifecycle contract](package-vulnerability-assessments.md#selected-release-lifecycle)
  applies independently of advisory scope, filter, pagination and output cap.
- **Exact-release batches.** Two to 30 npm CLI operands or TypeScript MCP
  `targets` (1–30) use `package-vulnerabilities-batch.ts` for validation and
  rendering. Native MCP uses the Rust `VulnerabilityBatchQuery` and renderers.
  Both return ordered assessments and use host-specific retry syntax. Native
  MCP error details also retain REST metadata such as `status`, `title`,
  `type`, `instance` and the original `apiCode` when translated. The
  CLI exits 1 on any failed lookup. MCP sets `isError` on all-failed batches
  and whole-call failures. A single CLI operand or MCP `target` keeps the
  single report. See [batch evidence](package-vulnerability-assessments.md#exact-release-batches).

- **Full advisory reports.** CLI `--details` and MCP `details: true` enable
  the same bounded direct source projection in text or JSON. Omitted/false
  controls, verbose alone and JSON alone omit it. Independent top-level
  `sourceDetails` preserves original row order/identity despite assessment
  dedup, including complete Markdown and per-source errors. Typed source
  errors retain useful assessments: CLI exits 1; MCP returns the result
  without `isError`. When reports were requested and dependency occurrences
  are also present, text explains that embedded source details cover direct
  rows and gives a native follow-up: CLI `vulns <advisory-id> --verbose --json`, or
  MCP `pkg_vulns` on the dependency's `registry:name@resolvedVersion` with
  `details: true`. Transitive-only results also advertise the native
  dependency report route without claiming source reports were already
  embedded.

- **Permissive MCP schema + in-handler validation.**
  `buildPackageVulnerabilitiesParams` is the single validator.
- **Filter-aware summary.** `minSeverity` + `includeWithdrawn` go
  straight to the service; the returned `vulnerabilityCount`
  reflects the filtered set. No client-side filtering.

- **Opt-in transitive audit.** CLI `--transitive` and MCP
  `include_transitive: true` enable the same additional graph-analysis request;
  omission and explicit `false` retain the direct-only path and its cost. The
  request first completes direct pagination, then performs one field-minimal
  dependency query using the exact resolved root version. The additive JSON
  `transitive` block is complete and lossless: it contains
  `scope: "resolved_dependencies"`, `advisoryScope`,
  `withdrawnAdvisoriesIncluded: false`, a numeric summary
  (`totalPackagesAnalyzed`, selected `packageCount` / `occurrenceCount`, complete
  `affectedCount` / `nonAffectingCount` / `unknownCount` / `totalCount`), and
  `packages[]` with every selected dependency-version/advisory occurrence,
  explicit affectedness, matched ranges and higher-fix candidates. Summary count
  partitions always include zeros. New package counts omit zeros and the selected
  count implied by `occurrenceCount`; package `totalCount` is omitted, and `all`
  emits no package counts. Previously published fields keep their exact shape,
  including empty matched-range and fix arrays. The raw graph and occurrence
  cap are not returned; malformed identity/count/fix evidence fails closed
  rather than producing partial direct-only success.

- **Filter boundary and surface text.** `min_severity` / `--severity` applies
  to both direct and transitive evidence, as does `advisory_scope` / `--scope`.
  `include_withdrawn` / `--include-withdrawn` applies only to direct package
  rows; transitive withdrawn advisories remain excluded. CLI compact text shows
  every selected direct and transitive row, while MCP compact text shows at most
  five rows and uses `use verbose=true or format=json` when rows are hidden.
  Verbose text adds detail without changing CLI row completeness and shows all
  MCP rows. Both surfaces use "non-affecting" in scope labels, headlines and
  occurrence badges, with unchanged JSON field names and scope values. Package
  count lines sort by registry then name, like JSON rows. The parity test
  deep-compares equivalent direct and transitive JSON payloads and checks
  non-affecting text wording across both surfaces.
- **Unknown assessments.** Both surfaces accept unknown scope in direct and
  transitive modes. Complete backend totals include unknown-only packages;
  counts are never inferred from selected rows. Nonzero unknowns add native
  scope hints under affected-only output and human reasons on unknown rows.
  JSON preserves non-implied statuses and nonempty reasons. All four backend
  counters are required; summaries keep a fixed shape while new package counts
  use the omission rules above. See
  [assessment contracts](package-vulnerability-assessments.md).
- **Partitioning bySeverity buckets.** `summary.bySeverity` carries
  a `malware` key for `isMalicious === true` advisories; severity
  bands for non-malicious advisories with a positive CVSS score;
  and `unrated` for non-malicious advisories with no score. Every
  returned advisory lands in exactly one bucket — `MALWARE + crit
  + high + medium + low + unrated = advisories.length`. Malware
  advisories sort first regardless of severity score; `unrated`
  advisories sort last within the active bucket.
- **Typed `VERSION_NOT_FOUND`.**
  `PackageIntelligenceVersionNotFoundError` carries structured
  fields (`packageName`, `requestedVersion`, `availableVersions`).
  The classifier emits structured `details` in the error envelope.
- **Client-side `v`-prefix rejection.** Tag-style inputs like
  `v4.18.0` are rejected as `INVALID_ARGUMENT` with an actionable
  message before the service call.

### `pkg_deps`

- **Data-first envelope.** `runtime`, `groups`, and `transitive` are
  three independent blocks emitted based on what the backend
  returned and what the caller asked for, not on additional caller
  flags. `include_issues: true` adds a separate top-level `issues`
  block; issue analysis alone does not expose `transitive` unless
  `max_depth` or `include_importers` independently requests that output.
- **Issue-analysis request.** CLI `--issues` and MCP
  `include_issues: true` use the shared request builder and service
  parameter. The option is uncoupled and opt-in: omission/false preserve
  existing selections and cost. A true value selects the lazy
  `dependencyIssues` subtree and the companion graph; omitted depth means
  full graph analysis, while `--depth N` / `max_depth: N` bounds both the
  issue scope and graph.
- **No `include_groups` input.** The data-first envelope emits the
  `groups` block unconditionally when the backend returned
  `dependencyGroups`, so an `include_groups: true` input would be a
  silently ignored no-op.
- **Dependency list naming.** Every list of dependencies in the
  envelope uses the `items` key: `runtime.items`, `groups.items`
  (array of groups), each group's nested `items` (array of member
  deps).
- **Lifecycle filter echo.** `filter.lifecycles` is the
  canonicalised, deduplicated, display-order-sorted array the
  backend actually received. Emitted only when the caller supplied
  a non-empty input.
- **Null vs empty matters.** `groups` is omitted entirely when the
  backend returned `dependencyGroups: null`; emitted with
  `items: []` when the backend returned a non-null
  `dependencyGroups` with zero groups (filter matched nothing).
- **Terminal-only dedup.** Crates feature groups can contain
  duplicate `{name, constraint}` tuples (target-cfg branching). The
  terminal formatter collapses them; the JSON envelope preserves
  every duplicate the backend emitted.
- **Preprocessed transitive.** `transitive.packages[]` carries
  `{registry?, name, version?, importers?}` records. Exact unambiguous graph
  matches retain registry independently of importer output; absent or ambiguous
  matches omit registry/provenance. Importers retain registry/name/version/constraint.
  Text qualifies non-header namespaces and MCP `include_importers: true` displays
  provenance while keeping issue summaries compact. `conflicts[]` is typed
  `{name, requiredVersions, requirements}` when decodable;
  `circularDependencies[]` is typed `{cycle: string[]}` when decodable.
  Each conflict requirement preserves one backend edge in its original
  multiplicity/order as `{constraint, dependencyType, importer, target}`.
  Importer and target identities carry registry/name/version; synthetic-root
  edges use the inspected package identity with `root: true`. Graph indices
  never escape the envelope and the raw DAG is deliberately dropped.
- **Dependency issue envelope.** `issues` contains `total`, `scope`
  (`{mode: "full"}` or `{mode: "depth_limited", maxDepth}`), and
  `deprecated`, `outdated`, `duplicates`, and `conflicts` records, each
  shaped as `{count, items}`. Registry fields on issue rows and importer/target
  identities are canonical lowercase in the envelope. Names, resolved/latest
  versions, deprecation reasons, severity, repository URLs, required versions,
  declared constraints, dependency types, and edge multiplicity/order retain
  their backend values. Zero analysis emits `total: 0` and all four empty
  category records. JSON preserves backend order/multiplicity; text-only
  sorting, grouping, and bounds do not alter parity JSON.
- **Issue text and cost boundary.** Both surfaces use the shared formatter.
  Compact output reports total/scope and all four counts, then caps examples
  at three per category and conflict constraint/importer groups at three each.
  Every compact issue evidence line is bounded to the resolved terminal width
  with formatter-authored ASCII `...`; verbose output wraps long evidence and
  remains complete. MCP uses the formatter's 80-column default; CLI supplies its
  current terminal width. MCP's descriptor signals that omitted `max_depth` traverses
  the full graph and that `max_depth` bounds analysis cost and scope.
  CLI `--verbose` renders all selected issue rows and requirements; MCP keeps
  text compact and supplies `Pass format: "json" for complete issue details.`
  when bounded evidence is omitted. The service query selects
  `dependencyIssues` through `@include(if: $includeDependencyIssues)` with
  default false, so normal/false calls do not compute or fetch that subtree;
  issue mode fetches the internal companion graph but never exposes it. Because
  the selected backend fields are nullable, explicit issue mode fails closed when
  either `dependencyIssues` or the companion graph is absent. Ordinary transitive
  conflicts fail closed when indexed `conflictingEdges` are present without the
  companion graph; edge-free conflict summaries remain valid without it.

### `pkg_changelog`

- **Package-only compact target.** MCP `target` and CLI positional spec accept `registry:name`, `@version`, and `@from..to`. Repository and site targets are rejected before network access. CLI `--from` / `--to` remain human-oriented flags on a bare spec.
- **Exact selected release.** `@version` queries `packageInfo.selectedVersion.changelog` and returns one resolved release. Missing pins are `VERSION_NOT_FOUND`; no-notes releases succeed with `hasChangelog: false`.
- **Mode mutex enforced client-side.** A from bound + `--limit` / `limit` together → `INVALID_ARGUMENT`. Exact pins also reject `limit`.
- **`filter.*` echo tracks explicit fields only.** Backend-default values never round-trip as caller intent. Exact mode echoes `filter.version`.
- **`entries: { count, items }` shape.** Mirrors `runtime: {count, items}` from `pkg_deps`.
- **Empty selections succeed.** `source: null` plus no entries is a successful empty timeline, not `NOT_FOUND`.
- **Commit analysis notices.** Changelog and upgrade review share plain-language
  explanations for known generation reasons. JSON coverage retains generation
  codes, including new codes the formatter has yet to learn.
- **`--verbose` / `--no-body` / `--json` interaction.** Default
  terminal output truncates each entry's body at 10 lines.
  `--verbose` lifts the cap (terminal-only). `--no-body` mirrors
  MCP's `omit_bodies: true` and affects both terminal and
  `--json`. `--no-body` + `--verbose` is rejected.

### `pkg_upgrade_review`

`pkg_upgrade_review` and `githits pkg upgrade-review` use the same pure
human-readable formatter. The CLI supplies `process.stdout.columns` and ANSI
enablement; MCP supplies no ANSI and uses the formatter's 80-column default.
The two surfaces use host-specific expansion and retry syntax. TypeScript text
keeps copyable commands on their own lines even when they exceed the display
width. Check compact and verbose views independently. Compare ordered summary
JSON including effective checks, filtered counts, uncertainty and bounded examples. Compare
detailed evidence with `--verbose --json` and `verbose: true, format: "json"`.
See the [migration guide](pkg-upgrade-review.md#compact-json-for-triage).

### `list` / `read` / `grep` (inventory and file-exploration bundle)

`list` uses the transport-neutral `ListService` and shared request, response,
error, and text helpers. `read` uses `ReadService`; `grep` uses `GrepService`
and the shared mixed-source request, result, error, and text helpers. The
retained CLI `githits code grep` continues to use the legacy code-navigation
service and `grep-repo-*` helpers. Live parity fixtures cover package and
explicit-site list JSON shapes, while focused tests cover request
normalization, pagination, actions, errors, and text output.

- **`list`**: literal paths and globs form a union. Selected directories expose
  immediate children unless `recursive` expands them; glob depth is
  independent. JSON returns backend-authored read/browse actions and an opaque
  continuation cursor. Text renders Sources, an exact native read recipe when available, and paths;
  Preparing and scoped recovery follow the inventory. Silent CLI output contains
  paths only.
- **`read` code branch**: envelope uses `path` (not `filePath`) to match
  returned list action/path. Binary files: `isBinary: true` +
  `content` omitted (not `null`). INDEXING details may carry
  `indexingRef`, `indexingEstimate`, and any backend-provided
  indexed refs/versions; callers must branch on whichever retry
  candidates are present instead of assuming every tool has all fields.
  Missing exact paths preserve `details.filePath` across surfaces while
  `details.action` renders the matching MCP or CLI recovery syntax.
- **`grep`**: Both surfaces build the same one-page `GrepParams`, preserve the
  validated `GrepResult`, and render through `formatGrepText`; the MCP schema
  maps snake_case arguments to the shared request builder. Regex, case-sensitive
  matching, zero context, `ALL` repository corpus, 100 matches, and zero
  preparation wait are the unified defaults. Page text keeps scope readiness,
  traversal, omissions, exact backend read actions, and cursor guidance; JSON
  keeps backend occurrence order. See [Unified grep](unified-grep.md) for its
  full schema and result contract. The legacy CLI `githits code grep` retains
  its literal matching and Unicode-aware case folding by default, source-only
  filters, symbol hydration,
  per-file limit, and separate error/output behavior; it is not an MCP pair.

See [Repository target grammar](repository-targets.md) for the shared GitHub, Codeberg, GitLab, Launchpad, kernel.org, and Googlesource addressing contract and provider-preserving response identity.

See [Unified read](unified-read.md) for backend-owned source resolution, fragment ranges, indexing waits, Ask pointer translation and release migration.

### Shared source and preparation wording

Search/status, public grep/list and annotated reads use the same neutral identity,
absolute known date, historical ref and preparation timing clauses. Shared source
and preparation formatters live in MCP shared presentation; callers own evidence
attribution, placement, width/color and exact native actions. Sources identify
served content; Preparing identifies actual work. Only exact raw repository/full
SHA equality plus HEAD/default-branch intent proves `observed HEAD`. Public grep
has no selected date or HEAD proof and omits them. Requested commits differing
from actual preparation remain separately labelled. Retained ended searches say
`indexing at last check` and require a new search for updated results.

List text requests minimal provenance; JSON retains selected full timestamps,
nulls/omissions and existing metadata/actions. Its read guidance retains the
package or scoped PAGE action path base independently of pinned display labels.
Raw CLI reads, non-annotated legacy inventories and silent lists retain their
pipe-friendly bytes. Human legacy recovery stays visible; structured warning
projections are not rewritten.
