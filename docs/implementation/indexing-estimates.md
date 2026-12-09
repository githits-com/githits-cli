# Uniform indexing estimates

The backend owns preparation state and duration evidence. The core service module
`services/indexing-estimates.ts` owns the shared GraphQL selection and decoding.
The MCP shared `indexing-wait.ts` and `indexing-estimates-text.ts` own the existing
wait recommendation policy and human timing wording, reused by the CLI.

Existing waiting clients select result-level `indexingEstimates` on grep, list,
read's `CodeContextResult`, fetchCodeContext, listRepoFiles, grepRepo and
listPackageDocs. Discovery already selects the same array in progress. Nonwaiting
documentation and symbol-ambiguity read branches select none. This client has no
structural diff, versionDiff, codeOverview or listSymbols API; raw codeDiff does
not wait and receives no added selection.

Each entry retains kind, requested target labels, repository URL and commit when
known, unavailable reason, and estimate lower/upper/elapsed seconds, sample count
and source. All entries survive normalization and JSON projection. Null wire
values normalize to optional fields. The wire array is required; ready results
retain `[]`. Newly added public provider fields are optional so injected service
implementations can adopt them without breaking source compatibility. This does
not relax backend response validation.

Bounds are advisory total repository indexing execution seconds. They exclude
queue, retry, query and hosted-documentation time and are neither remaining ETA
nor guaranteed bounds. Active elapsed execution is observable evidence only;
never subtract it from bounds. NO_HISTORY may carry elapsed-only evidence or no
estimate. DOCUMENTATION/UNSUPPORTED_WORK has no duration model. Coalesced work can
have no commit SHA. Readable results can coexist with a pending refresh.
Existing statuses, partial evidence, cursors and singular estimate semantics
remain independent. In particular, pending read's deadline handoff can carry
uniform timing while the singular estimate is null.

The shared wait recommendation takes the largest upper bound, adds ten seconds,
and rounds up to ten seconds. Uncovered work adds a 30-second floor; no bounds
uses the unchanged 30-second default. It never sums work or target labels.
Discovery and grep/list suggestions cap at 120 seconds; read and legacy
navigation cap at 60 seconds. Explicit TypeScript CLI and MCP requests can
allow up to 210 seconds. All wait arguments and retry actions use milliseconds. The
indexing wait default is 30,000 ms across surfaces; unified grep continuation
never waits. There is no automatic retry, polling or new status API. Grep
preparation errors use the same estimate-aware native retry action as list/read,
retaining available singular timing evidence. Annotated reads with a pending
refresh offer a bounded check for a newer file after the content. This does not
imply that waiting converts binary content into text; plain CLI file content
remains raw. Ended searches with pending source preparation suggest repeating
the original search with a bounded wait, while active searches retain their
search-status action. No-history preparation still recommends a wait.

Annotated text displays total duration and active elapsed evidence; JSON
preserves provenance and work identity. Pipe-friendly raw paths and source
content remain raw. Grep lists resolved sources one per line under `Sources:`,
marking sources not yet reached by pagination as `(not reached on this page)`,
other sources without returned matches on an incomplete search as `(no matches
returned)`, or `(no results)` when the search is complete. A separate
`Preparing:` block groups actual repository/documentation work and timing once
per estimate. When readable list rows or a continuation are available, the retry sentence explicitly checks for newer results and omits the old cursor. Duplicate/package requested inputs and their suggestions remain
attached beneath that work; pending inputs without an estimate keep label-only
rows. Non-preparation omissions remain under `Not searched:`, with the supplied
reason and `you can retry` or `do not retry unchanged`. `you can retry` does not
guarantee recovery, and `do not retry unchanged` does not mean permanently
unavailable. Hosted-site matches do not establish package-version provenance.
The existing cursor instructions follow the matches. Follow-up names only the
original inputs with retryable omissions or scope failures, preserving the
pattern and matching controls. It names the cursor control to omit for a fresh
search; preparation also suggests setting a bounded wait without repeating the
same duration in seconds. Generic native retryability does not imply
preparation. Terminal failures do not invite an unchanged retry. The cursor
continues the existing search, including sources not yet visited, and cannot
retry omitted targets.

## Consistent preparation and error presentation

Human read/list output combines each target's preparation state and compact
`estimated total: lower-upper` / `elapsed: seconds` evidence on one row. Hosted
documentation has no estimate; missing timing history says `no estimate yet`.
Readable content may coexist with these rows and does not become an omitted
source. Search/status retain their lifecycle and session-native actions; their
preparation annotations do not label queued/searching work as active index
execution. Legacy annotated consumers reuse the same rows; raw CLI reads and
`list --silent` remain suitable for piping.

Preparing repository rows prefer the actual entry's repository/full SHA, rendered
with an 8-character display SHA. Matching independently dated resolved-requested
facts may add a date and `observed HEAD`; full raw URL/SHA equality and verified
HEAD/default-branch intent are required. Ref labels, dates and SHA prefixes are
not proof. Served dates are never borrowed. Missing job identity keeps the
supplied labels. Ended search timing says `indexing at last check`; it supplies
no poll action. `source-provenance-text.ts` owns the common row grammar.

`indexing-estimates-text.ts` owns the Preparing section, Indexed alternatives
prefix, and native retry sentence shared by successful notices and errors.
Immediately indexed version/ref alternatives stay beneath their matching
requested target; suggested refs remain separate advisory facts. Its rows use
terminal-aware hanging indentation and stay separated from file content. Free
prose normalizes word spacing; raw file content and copyable actions bypass
prose wrapping. `mapped-error-text.ts` owns human error wording. Tool boundaries
supply native retry actions; core and error classifiers retain backend facts
instead of appending mixed CLI/MCP syntax. A single grep preparation issue
renders its target, compact state, and timing once; any path detail remains
separate. Multiple issues retain their individual diagnostics. Classification,
raw input indices and backend diagnostics are preserved; derived unnamed-input
hint labels consistently use one-based `Target` numbers. Default/text MCP errors
are readable `isError` results; only explicit JSON serializes the existing error
envelope. Progress IDs remain in JSON; actionable backend hints and ref/version
alternatives remain visible. Non-indexing errors describe alternatives as
available rather than indexed; code-diff alternatives retain their version and
ref identity. Rate-limit retry durations render in seconds while JSON retains
the supplied timing fields. Core preserves supplied hints even when embedded in
the raw message; only presentation deduplicates visible prose. Host auth/terms
remediation and cancellation retain their contracts. Retryable failures without
a supplied action or existing retry wording end with readable retry advice; JSON
retains the retryability field.

Zero-wait list GraphQL errors supply `estimated_indexing_duration` separately
from successful uniform arrays. Core shares the existing error-duration decoder
with navigation, including its existing aliases, and retains requested package,
repository and indexed-version alternatives. Rendering/recommendations use this
singular evidence without fabricating uniform entries. A canonical `site:` target without uniform metadata is described as preparing documentation, not repository indexing. Explicit JSON preserves
these distinct shapes. A supplied singular upper bound uses the same bounded
recommendation formula; no timing uses the existing default.

## Deployment prerequisite

Backend PR [#2980](https://github.com/githits-com/pkgseer-backend/pull/2980)
merged as `884d09bda21666d63386bc23e267e0812a4d06e7`. Containing revision
`bd9043e8305b24255c9a623d373d50afaa15da83` deployed to dev through
[run 37301772368](https://github.com/githits-com/pkgseer-backend/actions/runs/37301772368).
Backend-owner authenticated checks verified pending/ready metadata, both diff
sides, null-singular read handoff, retained pagination and clearing to `[]`.

Production field support was verified on 2026-10-06 during 0.27.0 release
preparation against `https://oss.githits.dev/api/graphql`. Ten complete client
query documents passed validation with only their root execution skipped:
unified read, compact/detailed list, grep, listRepoFiles, fetchCodeContext,
grepRepo, listPackageDocs, search and search status. An unknown-field negative
control was rejected even under the root skip, proving that the complete
documents were validated. This covers every new result-level array and commit
date selection without creating indexing work; it does not assert a backend
deployment revision or pending-state execution. Local evidence is retained under
`.agent-eval/release-0.27.0/`. No compatibility flag or missing-field fallback is
provided. Hosted adoption still requires the released package and deployment.

Release-preparation execution checks also passed the authenticated production CLI
stable cohort (161 smoke steps) and ten focused local MCP requests covering
resolver text/JSON, read JSON, list text/JSON, grep/search JSON, overlapping
changelog preview controls and text/JSON validation errors. Source smoke suites
passed in file-auth mode with expected unauthenticated skips; built Node CLI/MCP
smokes passed. The default-auth source launches could not use credentials under
the disposable home, so authenticated checks supplied the host token only through
an in-memory child environment. No credential was printed.

The broad ad hoc authenticated MCP smoke did not complete: its SDK caller hit the
default 60-second request timeout without recording the failing tool. Focused
checks establish the changed surfaces, not a passing broad MCP live cohort.
Experimental Research was not rerun; its existing backend investigation remains
in the backlog.

Two local Codex CLI-skill workloads (`unified-search-investigation` and
`resolution-follow-up`) produced successful structured answers in 121.5 seconds.
The captured CLI commands included fuzzy resolution, followed by source evidence
for both Lodash candidates; the answer retained MEDIUM identity uncertainty.
The original metrics counted 13 logical calls but omitted the resolver CLI
invocation; raw stdout confirmed that invocation. Release preparation fixed the
missing harness mapping and added accounting/isolation regression coverage;
reparsing that captured trace includes the resolver without rerunning the agent. Reports recorded no warnings; Skills mode did
not produce a separate isolation-violations artifact. These are trace observations,
not quality grades or before/after improvement claims. Artifacts remain under
`.agent-eval/release-0.27.0/skills-eval/`.

## Prior grep increment verification (2026-10-05)

The client increment passed 2,302 focused core/service/shared/grep parity/smoke/
files/search tests, plus 95 formatter/read/files tests for the final shared hint
correction. Positive responses exercise every distinct waiting service normalizer,
including multiple work entries and pending read with null singular timing.
Regression cases cover unknown history, unsupported documentation, caps, elapsed
time beyond estimated bounds, partial evidence, native retries and pagination.

Typecheck, format/lint, builds, packed public-package validation and built CLI/MCP
smoke passed. Authenticated source CLI dev smoke passed both stable and experimental
cohorts. Source MCP stable dev smoke passed; its experimental Research URL-source
thread follow-up failed after 200 seconds and remains a separate backend
investigation in the backlog. Smoke assertions were corrected for verified short
changelog bodies and URL-based site root read actions.

The first full local unit run had 5,354 passes and nine failures: one optional
provider projection defect, corrected here, and subprocess timeouts. All failed
files passed isolated rechecks (104 tests). Initial Linux and Windows CI each had
5,381 passes and one stale list-footer expectation; that expectation and the
related smoke fixture were corrected. CI's Bun 1.4.2 declaration build also
required explicit annotations on the new exported selection and schemas. With
those annotations, the same MCP build passed locally, as did 645 focused
service/list/smoke tests. The updated CI run supplies final full-suite validation.
The targeted local-dev grep agent eval completed six calls successfully, with no
failed calls or isolation violations. It used warm data and did not exercise
pending indexing; no grading or quality claim is inferred from its final confidence.

Internal review and three external rounds completed clean after fixing conflicting
fixed/evidence-based wait instructions and sharing multiline CLI hint formatting.
The single final fresh-context check found no material issues. An optional missing
entry wait-floor guard was rejected: the verified backend contract emits entries
for all pending work, including hosted docs and coalesced targets, so the suggested
trigger lacks evidence. No speculative fallback or new duration model was added.

## Shared error and preparation UX verification (2026-10-05)

The final full unit suite passed 5,477 tests in 233 files after the alternative-label, retry-unit, hosted preparation, annotation-separation and wrapping corrections. Typecheck, both builds, packed public-package validation, source unauthenticated CLI/MCP smoke and built CLI/MCP smoke passed. Tests cover default/text/JSON errors, host-provided authentication actions, compact preparation rows, native wait units/caps, pending empty inventory, readable content with refresh, and preservation of raw CLI output.

The initial authenticated dev checks were blocked in macOS Keychain credential access. A user-requested retry on 2026-10-05 succeeded: CLI list returned ready express 1.0.3 paths, and CLI/MCP list returned pending SQLAlchemy rel_2_0_0 with advisory total bounds of 38-57 seconds and native 70000 ms retry actions. A cold rel_2_0_1 MCP read returned the same total bounds, observable elapsed execution of 0 seconds and a 60000 ms retry action. Later bounded reads returned source. The live read exposed overlapping ref-only alternatives in both backend arrays; the shared text formatter now lists those refs once while retaining distinct package versions and all JSON evidence. After that correction, a cold rel_2_0_2 live MCP read confirmed a single indexed-ref line with the same timing and native retry advice; 104 focused formatter/read/list tests and the build passed.

A 1 ms read still returned a backend TIMEOUT with no indexing metadata, exposing the phrase "Repository preparation exceeded waitTimeoutMs before an indexing target was available." A transitional readable result also had provisional target resolution with empty indexingEstimates; the next read was current. These observations need backend contract investigation before inferring pending timing from that state; see the backlog. Production schema support was unverified at that checkpoint; the release validation above closes the field-support gate. The earlier neutral and explicit GitHits agent evaluations did not establish pending-state agent UX or a quality claim; live tool checks do not replace qualitative agent evaluation.

Internal review and three external Claude rounds completed with no remaining material findings. The final fresh-context check confirmed format propagation, native wait units/caps, preserved raw output and zero-wait list metadata. Prose spacing normalization was retained as intentional presentation behavior; no source-content formatting or structured evidence changed.

CI declaration builds use Bun 1.4.2. The optional list-error metadata constructor parameter explicitly includes `undefined`; the matching declaration build and packed-package validator passed with that version, alongside 70 focused list tests.
