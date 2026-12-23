# Agentic eval usage metrics

## Purpose

The agentic eval runner preserves raw workload evidence and now derives a
schema-v3 `metrics.json` artifact for local inspection. `report.json`
and the console summary are review aids built from that artifact; they do not
replace the raw terminal output or `tool-calls.json`.

This is local maintainer tooling plus the repository's dedicated Luna CI
workflow and its Braintrust persistence boundary. It is not a deterministic CI
gate or quality judge. Named Luna suites, local paired/offline comparisons,
release-merge, manual or explicitly authorized pull-request
execution, and normalized per-workload history are implemented here;
answer-quality scoring remains a later phase.

## Unified MCP grep versus release 0.24.0 — 2026-09-30

[PR #439 run 36717422684](https://github.com/githits-com/githits-cli/actions/runs/36717422684)
evaluated `ba5d4411f69c4f120d2ba9c96a88a39020fa4199`. Its
[Braintrust experiment](https://www.braintrust.dev/app/GitHits/p/githits-cli-agent-evals/experiments/pr-439-r36717422684-a1)
(ID `37616400-1048-4b73-ad4d-1238ec5b8194`) links to the exact
[v0.24.0 release baseline](https://www.braintrust.dev/app/GitHits/p/githits-cli-agent-evals/experiments/main-r36699628336-a1)
(ID `ac4ca688-105b-4b68-9c7c-079992661dea`) at
`8ae11a466345d082ec1b14afa863e286286dd126`.

All 64 PR cells succeeded, with 237 logical MCP calls and five recovered tool
failures. Readback matched all 62 release cells by `metadata.cellId` and
identical stable `input`, including prompt hashes. Codex 0.159.2, GPT-6 Luna,
low reasoning, JSON-schema reporting, metrics schema, reporting contract, and
result schema match. No isolation/validation violations were recorded. The two
new mixed-docs cells have no release counterparts and are excluded below.

| Metric, matched 62 cells | Release | PR | Change |
| --- | ---: | ---: | ---: |
| Total tokens | 6,534,467 | 6,362,483 | -2.6% |
| Logical MCP calls | 239 | 229 | -4.2% |
| Rate-based estimated cost | $0.268584 | $0.258816 | -3.6% |
| Cumulative agent duration | 839.032 s | 877.207 s | +4.6% |
| Recovered tool failures | 4 | 5 | +1 |

Full-guidance matched cells used 9.3% fewer tokens and 13.5% fewer MCP calls;
intent cells used 3.1% more tokens and 3.0% more calls. These aggregates include
unrelated workloads and one execution per cell; they do not isolate copywriting
effects or establish repeatability, billing, latency, or graded answer quality.

Source grep was less efficient in this sample:

| `code-grep-investigation` scenario | Release calls | PR calls | Release tokens | PR tokens |
| --- | ---: | ---: | ---: | ---: |
| Intent | 4 | 8 | 108,705 | 161,467 |
| Full guidance | 2 | 4 | 83,920 | 93,732 |

Both answers identify the same import sites in `lib/application.js:26` and
`lib/express.js:19`. The PR's first regex precisely found the two imports; it
then read nearby windows and grepped `Router` to locate uses. Release's broader
case-insensitive literal `router` search surfaced those uses earlier. The extra
calls are visible agent query/follow-up choices, not malformed grep output or
failed grep calls; they are not evidence of an overall source-grep efficiency
improvement. Intent also read an unrelated later application window before
locating the router getter. No instruction or default is changed from this one
sample.

Both new `grep-mixed-docs` cells succeeded with four calls each. Intent used
quick-start, one mixed grep, and two exact reads. Full guidance first searched
for docs, then used mixed grep and two exact reads. Both preserved canonical
repository targets and hosted page URLs, reported the bounded page and more
available, and stopped without unnecessary continuation. The full-guidance
answer selected an Express 3.x page from the broad site scope and made no claim
that its hosted content was pinned to package 5.2.1. These are observed usage
and answer facts, not quality scores.

## Release 0.23 review — 2026-09-28

The initial [52-cell PR run](https://github.com/githits-com/githits-cli/actions/runs/36414741106)
evaluated PR #427 at `10f39893d35feecd5188a87a65a41bf5da9ee7b5` with Codex
0.158.0, GPT-6 Luna, low reasoning, and local MCP. Its persisted experiment is
[pr-427-r36414741106-a1](https://www.braintrust.dev/app/GitHits/p/githits-cli-agent-evals/experiments/pr-427-r36414741106-a1),
linked to `main-r36412221139-a1`. Readback verified 52 successful eval roots
and identical inputs for all 52 matched baseline cells. Offline comparisons
also accepted the model, reasoning, prompts, reporting contract, result schema,
and guidance identities; harness Git differed, preventing repository-only
attribution. The published 0.22.1 baseline used GPT-5.6 Luna and cannot isolate
release effects from the model change. The earlier GPT-6 baseline
`main-r36114327507-a1` has the same 52 inputs but older agent/runtime identity.

| Scenario | Cells | Main → PR logical calls | Main → PR cumulative seconds |
| --- | ---: | ---: | ---: |
| Discovery | 2 | 3 → 0 | 21.9 → 24.8 |
| Intent | 25 | 119 → 126 | 341.0 → 389.9 |
| Full guidance | 25 | 72 → 80 | 330.2 → 390.5 |

Estimated base-rate cost rose from $0.22084 to $0.23392. These single-run
measurements include network/model variation and do not establish a performance
regression. Execution/report success and self-reported confidence are not
answer-quality grades. Raw tool traces and final answers revealed:

- All 50 intent/full cells used GitHits. Both discovery canaries used web
  evidence instead; the baseline router canary already bypassed GitHits, and
  earlier GPT-6 runs also contain zero-call cells. This is routing variability,
  not proof that the changed package broke discovery.
- Two `express.Router` heading reads returned
  `DOCUMENTATION_SECTION_UNRESOLVED`, and one guessed OpenCode file returned
  `FILE_NOT_FOUND`; all three agents recovered. Main already had heading and
  missing-file recovery cases.
- The full RubyGems answer incorrectly treated the historical critical
  CVE-2022-30123 as affecting Rack 2.2.8 after requesting `advisory_scope: all`.
  The text mixed 25 affecting and 25 historical records without per-record
  applicability labels. The shared CLI/MCP formatter now labels the existing
  service boolean explicitly; four mixed-scope regressions failed before the
  fix and pass afterward. JSON is unchanged.
- A Lodash answer lowered confidence because upstream advisory/fix/deprecation
  evidence conflicts; the earlier GPT-6 baseline reported the same conflict.
  This repository's formatter cannot resolve upstream advisory data.

The release CI's first Windows attempt timed out a six-probe eval test and a
three-container auth test; the latter left temporary `APPDATA` visible to a
later path test. The unchanged rerun passed. The tests now run one setup per
case with separate fixtures, and the Windows path test supplies both AppData
directories. A second Windows attempt showed that a single lock-owner probe can
reach its own five-second deadline, matching Bun's default test deadline. The
auth fixture now performs one token resolution instead of redundantly loading
tokens again and has a ten-second integration-test budget so the bounded probe
and environment cleanup can finish. Auth locking and eval production behavior
are unchanged.

## Custom Codex model configuration

One-off workloads and named suite `run` accept `--codex-config <file>` with an
explicit main TOML config. `scripts/agent-eval-codex-config.ts` owns safe model
projection; the runner owns effective selection, environment passthrough,
isolation, and redaction. The suite resolves one model/reasoning/report-format
matrix and propagates it to child execution and artifacts.
See [usage](../../eval/agentic/README.md#custom-codex-model-configuration).

Only model/provider/effort/catalog settings are projected. Other root keys and
unselected providers cannot enable ambient MCP servers, instructions, skills,
plugins, or shell settings. The selected Responses provider must use env-key
auth, with no literal token, auth command, or credential-bearing URL. Parse
errors do not echo source text. Model/effort overrides remain explicit.
Dedicated eval `CODEX_HOME`, disposable workload OS homes, instruction/skill
preflight, `--ignore-user-config`, and external app/plugin disables remain.
Codex 0.154 suppresses native profile loading with that isolation flag, so the
runner injects model settings through CLI overrides instead of `-p`.

Codex MCP runs require GitHits startup in generated config and launch arguments.
A wire probe reproduced optional startup sending the first inference request
before MCP initialization/tool listing. Required startup exposed all 17 tools
before inference. The runtime-generated `codex-config.toml` remains the MCP
configuration audit; selected provider overrides appear in launch metadata.

The caller supplies the selected provider's credential environment variable; the
runner does not locate key files. That variable is added to the existing
allowlist and its raw/JSON-escaped values are redacted. `run.json` and workload
metadata record `codexConfig.path`, `sha256`, `catalogSha256`, and `provider`,
effective model/effort, and `codexReportFormat`.

`prompt-json` omits wire-level schema enforcement but keeps the reporting prompt
and existing final JSON validation. Invalid reports are retained as failures
without repair or fallback. Default format is `json-schema`; historical format
omission normalizes to that default. Suite imports check matrix, shard, cell,
child model identity and report format. Braintrust rejects mixed suite identity
and records model/effort/report format on rows and experiment metadata.

The shared `.github/workflows/agent-evals.yml` owns the standard matrix: two
discovery cells, 25 intent cells, and 25 full-guidance cells (52 total), with
concurrency two/four/four. The trusted same-repository `agent-eval-openrouter`
PR label selects the operator-committed `eval/agentic/openrouter.toml`,
prompt-json and Codex 0.154.0. The repository provides only
`eval/agentic/openrouter.example.toml`, with a blank model and a low effort
example; no OpenRouter model is selected by default. Operators fill its exact
model ID and supported effort on a trial PR and keep the active config out of
main (leave the trial PR unmerged or remove it before merging). Keep its provider
`env_key` as `OPENROUTER_API_KEY`, the provider credential wired by CI. Release-merge,
manual-main and `agent-eval` PR runs retain Luna/low/json-schema and
current Codex. The old DeepSeek label no longer triggers a run; the measured
DeepSeek comparison below remains historical evidence.

Each scenario uses an isolated Codex home. OpenRouter execution reads the
original main-config path through the existing loader, preserving relative
optional catalog paths, skips OpenAI login and scopes
`OPENROUTER_API_KEY`/GitHits auth to execution; Luna retains stdin OpenAI API-key
login. Missing or blank config fails existing preflight before model execution.
No profile, config renderer, model registry or provider fallback is added. `BRAINTRUST_API_KEY` is
scoped only to the one aggregate export. Both job guards preserve same-repository
label authorization. Execution/report/export failures remain job failures, and
all three artifacts are retained. Runtime paths use step-level `runner.temp`;
GitHub rejects that context in job-level env. Validate with
`actionlint .github/workflows/agent-evals.yml` plus the Bun workflow contract
coverage; YAML parsing alone does not check context availability. The exporter
links PRs to the latest main experiment, currently Luna. Compare actual linked
base IDs, cell IDs and stable inputs before interpreting cross-model outcomes.
A single full attempt does not establish repeat consistency or replacement
quality, and has no automatic quality score.

No temperature control is added: a secret-free Codex 0.154 probe omitted
`temperature=0` from the wire and strict config rejected it. Reasoning labels
are vendor settings, not equal budgets. Whole-workload duration includes tools
and network, so it cannot establish model tokens/s. Unconfigured rate cards
retain unknown cost. OpenRouter routing may vary providers; env-key auth without
an explicit catalog uses fallback metadata, so long-context behavior is untested.

### OpenRouter CI proof — 2026-09-16

[Canary run 35093150512](https://github.com/githits-com/githits-cli/actions/runs/35093150512)
on [draft PR #401](https://github.com/githits-com/githits-cli/pull/401), code SHA
`e3fe68c40b80ac74d0c9fa59b0009b28c0841660`, passed execution, report, export and
finalization. Both workloads returned validated JSON and made 25 completed MCP
calls (package 5, router 20), with zero failed calls or isolation violations.
Regular CI also passed, including Windows. Downloaded output is retained at
`.agent-eval/deepseek-modal-pilot/github-openrouter-35093150512`; its 28-file
credential audit found zero matches.

[Braintrust `pr-401-r35093150512-a1`](https://www.braintrust.dev/app/GitHits/p/githits-cli-agent-evals/experiments/pr-401-r35093150512-a1)
(ID `cf6ec867-e67a-4adb-86bf-ace617b30dc0`) read back two eval spans and 25 tool
spans, with experiment metadata DeepSeek/high/prompt-json, channel PR,
exporter/schema 3. The SDK reported the actual base `main-r35085880981-a1`
(ID `13590571-39c1-4a33-831d-db144fb1fc7a`), whose sampled eval row is Luna/low.
This proves PR linkage under the current naming/export contract. Normalized
DeepSeek cost stays unknown; this canary has no quality scorer and establishes
integration rather than replacement quality or repetition consistency.

### Full-matrix runner incident — 2026-09-16

[Full run 35097872660](https://github.com/githits-com/githits-cli/actions/runs/35097872660)
on reviewed SHA `2d394d9fb9c30c1efc107f8835e0ad8f90e4cf0e` completed discovery
and intent with 26 valid reports, 219 MCP calls, four recovered tool errors and
zero isolation violations. Full-guidance evidence has 21 valid finals, two
malformed JSON finals (`docs-search-noise`, `docs-discovery`) and one cell with
no captured output (`package-upgrade-safety`). That shard lacks run/suite
artifacts despite exit zero. The summary failed and Braintrust correctly
rejected the missing suite before creating an experiment. Do not fabricate
missing lifecycle timing or treat the first attempt as a complete experiment.
All 553 downloaded files are retained; known-credential and runtime credential
field checks found zero matches.

A credential-free isolated driver reproduces the runner lifecycle fault:
`runWithTimeout()` waits on an unreferenced escalation timer after terminating
its child. With no remaining referenced work, Bun exits zero before that
promise settles and before reports are generated. Keeping the already-awaited
cleanup timer referenced (removing `unref` and its unused handle) fixes the
fault at its runner owner. The same driver now emits completion with
`timedOut: true`; ordinary completion, isolated timeout reporting and POSIX
process-group cleanup regression tests pass. Workload timeout stays 300 seconds;
no report repair or fallback is added. The complete rerun below retained all
50 cells and exported accurate evidence, including two final-validation failures.

### Full DeepSeek matrix comparison — 2026-09-16

[Full run 35099796991](https://github.com/githits-com/githits-cli/actions/runs/35099796991)
on SHA `81f4ae78f4c968689689e227f4f34fc6d6a53355` retained every cell and
successfully exported experiment
[`pr-401-r35099796991-a1`](https://www.braintrust.dev/app/GitHits/p/githits-cli-agent-evals/experiments/pr-401-r35099796991-a1)
(ID `a6313674-e0cd-45b0-8d5b-037d885f1876`). Native readback contains exactly
50 eval roots and 495 structural tool children. Its persisted `base_exp_id`
is `13590571-39c1-4a33-831d-db144fb1fc7a`, the actual linked
[`main-r35085880981-a1`](https://www.braintrust.dev/app/GitHits/p/githits-cli-agent-evals/experiments/main-r35085880981-a1)
Luna baseline on main SHA `b2d4513a9b910682f314a8e78dc344ae279d2e37`.
All 50 `metadata.cellId` pairs have identical stable inputs, including full
prompts and `promptSha256`. Scenario target-guidance identities, reporting
contract and result-schema hashes also match. Both use Codex CLI 0.154.0 and
the current 16-tool GitHits catalog. The PR adds model/reporting setup and the
runner lifecycle fix; this is not a change to the evaluated tool behavior.

| Observed metric | Main Luna | DeepSeek OpenRouter |
| --- | ---: | ---: |
| Validated successful reports | 50 / 50 | 48 / 50 |
| Cumulative workload duration | 787.752 s | 2950.371 s |
| Median workload duration | 13.556 s | 42.363 s |
| MCP calls | 205 | 495 |
| Failed logical tool calls | 5 | 3 |
| CLI tool calls | 0 | 0 |
| Total tokens, including cached input | 5,452,005 | 10,015,782 |
| Cached input tokens | 4,130,792 | 8,243,328 |
| Output tokens, including reasoning | 43,966 | 186,411 |
| Estimated cost | $0.454645, base-rate estimate | Unknown |
| Isolation violations | 0 | 0 |

| Scenario | Valid Luna / DeepSeek | Wall seconds Luna / DeepSeek | MCP calls Luna / DeepSeek |
| --- | ---: | ---: | ---: |
| Discovery, concurrency 2 | 2 / 2 | 18.187 / 50.905 | 7 / 24 |
| Intent, concurrency 4 | 24 / 23 | 97.516 / 392.632 | 112 / 234 |
| Full guidance, concurrency 4 | 24 / 23 | 114.328 / 411.488 | 86 / 237 |

Two cells failed unchanged final validation: `intent/package-overview-vulnerabilities`
returned a second JSON object after its first object; `full/code-file-navigation`
contained literal newlines inside its JSON answer string. Both Codex processes
exited zero, neither timed out, and their usage/tool/lifecycle evidence remains
complete. Thus the harness's process/report outcome is failed despite a zero
native exit code. The aggregate exporter succeeded and the summary's final
status correctly failed. Do not repair either final or relabel these outcomes
as success. All other 48 reports validated and self-reported success; that is
not a correctness grade. The three recovered tool failures were two `code_grep`
calls in `full/package-dependencies` and one `pkg_changelog` in
`intent/package-vulnerability-filter`.

Sampled paired answers illustrate the extra work without establishing better
quality. In `full/code-read-window`, both describe the same lazy router getter
and its two constructor options; Luna uses one MCP call, DeepSeek eight and a
much longer answer. In `full/docs-search-noise`, both explain Flask route
binding, variable rules and slash behavior; DeepSeek adds converters, URL
building and HTTP methods, using six calls versus two. In
`full/package-upgrade-safety`, both distinguish release/dependency/security
concerns and recommend manual verification; DeepSeek uses 23 calls versus
Luna's one batch review. These are manual observations of retained answers,
not judge scores or evidence that every additional statement is correct.

Source paths also differ. DeepSeek used MCP in every cell and made no native
web-search calls. Luna's discovery package answer used two native web searches
and a registry/OSV shell request, with zero MCP calls; its intent site-search
cell used one native web search. DeepSeek's 25 full-guidance shell executions
mostly read installed skills or list the disposable workspace; one checks an
OpenCode tag with `git ls-remote`. These are not GitHits CLI tool calls. More
MCP calls therefore cannot be interpreted as a quality improvement.

DeepSeek/high/prompt-json and Luna/low/json-schema are operational presets with
different vendor reasoning budgets and report enforcement. In this single
complete attempt, DeepSeek takes 3.75 times the cumulative workload duration,
3.13 times the median duration, 2.41 times the MCP calls and 1.84 times the total
tokens, while two finals fail formatting. Workload timing includes tool/network
work and does not measure provider tokens/s. No temperature control, automatic
quality scorer or provider-matched DeepSeek rate card was added. Keep Luna as
the default; this evidence does not support replacing it with this DeepSeek
preset yet. It also does not establish repeat consistency or relative model
strength under equal budgets.

All 564 downloaded files passed a known-credential audit before inspection;
raw malformed finals and the first attempt remain preserved. Local paired
answer/metric JSON and native comparison output are under
`.agent-eval/deepseek-modal-pilot/github-openrouter-full-35099796991/`.
The normalized Braintrust experiment and CI artifacts are the durable shared
sources. [Regular CI 35099722242](https://github.com/githits-com/githits-cli/actions/runs/35099722242)
passes Ubuntu/Windows tests, build/checks and Node/Bun compatibility on the
executed SHA. Internal preparation and the bounded external Opus follow-up
review of the lifecycle fix are clean.

### Modal pilot compatibility result — 2026-09-16

Modal authenticated and returned structured finals/usage but made no MCP calls.
Required startup repaired the initial omission of GitHits tools; a transparent
relay confirmed all 17 functions reached Modal in the `mcp__githits` namespace.
Direct flat function calls worked. Namespace/custom probes under `required`
returned HTTP 400 requiring a function; under `auto` they returned HTTP 200 but
no call, with 44 input tokens versus 319 for the callable flat function. This
points to adapter tool translation rather than a model capability result.
Native Codex/Modal also could not call GitHits after `/mcp` showed it connected.
Global MCP config is inherited by native profiles; duplicating it cannot change
the namespace wire format. Ordinary flat coding tools can still work.

A separate probe established that enforced JSON schema suppresses DeepSeek tool
calls. Modal rejected required flat tools plus schema with “Cannot combine tool
calls with constrained decoding”; automatic choice produced JSON promising a
call without calling. Removing schema in a diagnostic skills workload allowed
real CLI calls (`pkg_info`, `pkg_vulns`) but timed out at 180 seconds with no final.

OpenRouter improved namespace compatibility: its direct namespace probe returned
a function call carrying the correct namespace. Namespace plus enforced schema
still produced final JSON promising a call without calling. A real Codex test
using a dedicated main config and no schema completed GitHits `quick_start` and
`pkg_info`, returned the package result, and exited 0 without timeout/error events.
This proves tool integration, not task quality or repeated-run consistency.

The final isolated runner was also exercised with env-key auth, no explicit
model catalog, high effort, and `prompt-json`, matching the PR provider setup.
The package-overview-vulnerabilities workload completed five real MCP calls
(`quick_start`, `pkg_info`, two `pkg_vulns`, `pkg_changelog`) and returned a
validated final JSON report, process exit 0, no timeout or isolation violation.
Recorded workload duration was 60,900 ms; this is integration evidence, not a
model speed benchmark or a quality grade. A credential audit across 308 retained
pilot files found no raw or JSON-escaped credential matches.

Evidence is retained under ignored `.agent-eval/deepseek-modal-pilot/`:
`luna-1`/`luna-2`/`luna-3` preserve six completed baseline cells with actual tools
and no isolation violations; `deepseek-1` preserves the initial provider-override
failure; `deepseek-1-v2` the optional-startup omission; `deepseek-required-1` the
tool-free Modal canary. `tools-diagnostic-required/wire-tools-summary.json`,
`modal-tool-shapes.json`, `modal-tool-shapes-auto.json`,
`modal-flat-tool-schema-probe.json`, `native-profile-probe-2`,
`skills-prompt-json-probe`, `openrouter-tool-compatibility.json`, and
`openrouter-main-config-mcp-probe`, and `openrouter-runner-package` retain the
specific compatibility evidence.
The diagnostic prompt-json run separately records its actual schema-free
command; its original runner command metadata is not a matched measurement.
Failed evidence is preserved, and no numerical quality/speed/cost comparison is
reported from tool-free or incomplete output.

## Braintrust persistence contract

`scripts/agent-eval-braintrust.ts` is a post-run mapper and exporter. It loads
each labeled `suite.json` through `loadImportedSuite()`, rejects dry-run or
incompatible inputs before network setup, and requires contained report,
metrics, workload, and prompt evidence for every exported cell. Each suite
input must contribute at least one workload cell. Duplicate scenario/workload
cells, mixed target or measurement Git identity, mixed
agent/model/reasoning/surface/server identity, and incompatible reporting or
result schemas are preflight errors. Failed or partial cells are retained when
their child evidence is complete; tool-bearing legacy cells upgraded with null
timing are rejected because accurate structural spans cannot be created.

The repository pins the `braintrust` SDK in `package.json`. The earlier design assumption
that `Experiment.log()` could accept a scoreless eval row was disproved by the
installed SDK: its runtime requires non-empty `scores`. This phase has no
quality scorer and does not fabricate scores. Instead, the production adapter
initializes one experiment with `update: false`, artifact `repoInfo`, and
automatic Git collection disabled, then starts one top-level `type: "eval"`
span named by `cellId` for each row, creates and closes its validated structural
tool children, closes the eval root, calls `flush()`, and then calls
`summarize({ summarizeScores: false })` for the permalink. Agent execution is
not traced or instrumented by this boundary.
The exporter metadata contract is schema/version 3; both values are retained
in experiment metadata for regression attribution. The safe CLI result uses its
separate result-file schema version 2.

### Local Claude CLI skills runs

The harness records first-party Anthropic provider identity, requested model,
model reported by Claude Code's session initialization when available, CLI
version, timeout and concurrency, target and measurement Git identities, and
reporting-contract and result-schema digests. The same harness checkout owns
both workloads and the reporting contract. Each `--target-root` supplies the
CLI and installed skills from its target commit.

`--run <run-directory>` loads the contained run, metrics, and report evidence
for one local Claude skills run from clean harness and target commits. One workload is one
eval root. CLI skills rows have a null MCP scenario. Their stable input contains
the workload ID, measurement-relative path when available, exact persisted
prompt, and prompt SHA-256. Missing or escaping prompt evidence, mismatched
workload/metrics identity, duplicate workloads, dry runs, and unsupported
providers are rejected during preflight. Preflight derives the report inside
the run directory and omits machine paths and runtime configuration from the
export. It preserves failed cells when the required normalized evidence exists.

Claude-specific exporter metadata uses version 4. Rows retain the provider,
requested and observed model, surface, target and measurement commits, and
ordered normalized tool observations. Tokens are mapped from Claude Code's
terminal aggregate when supplied. Input totals include uncached, cache-read,
and cache-creation tokens. Reported USD is stored as an estimate with its
Claude provenance. Reasoning tokens, logical CLI counts, and per-command
durations or exit statuses remain unknown. CLI shell observations may group
commands or pipe output. The exporter keeps their observed starts as metadata,
with no structural children from which Braintrust could infer call counts.
Use the ordered `toolObservations` and `raw_tool_events` to inspect activity.

`--as-baseline` marks a local Claude experiment as a comparison baseline.
`--base-experiment <name>` resolves an explicit baseline within the project.
The comparison hash covers provider, Claude CLI version, requested model,
per-workload observed model (including absence), harness commit, invocation settings, report
and schema identity, and the complete stable prompt set. The actual stored
baseline eval inputs must also match before a candidate can initialize. The
candidate links the experiment ID, records its name and target SHA, and verifies
Braintrust's linked base after export. Local Claude results use result schema 2
with their run ID and the usual safe base readback. A baseline's own SDK
readback may include Braintrust's inferred ancestor. Candidate resolution
considers only the chosen experiment's explicit Claude baseline role and
compatibility.

### Experiment identity and baseline linkage

One exporter invocation is one immutable Braintrust experiment. Each
scenario/workload cell is one eval row and each normalized logical tool call is
one structural `tool` child beneath that row. The exporter owns stable names:
`main-r<RUN_ID>-a<ATTEMPT>` for a main execution,
`pr-<PR_NUMBER>-r<RUN_ID>-a<ATTEMPT>` for a pull request, and
`local-<branch-slug>-<UTC-timestamp-with-milliseconds>-<short-sha>` for a
local execution. Local branch slugs are lowercase, collapse each run of
non-ASCII-alphanumeric characters to one hyphen, and trim hyphens. GitHub
experiments use the workflow's real branch, full SHA, run ID, attempt, and PR
number; local exports resolve the branch from the evaluated suite unless a
detached suite requires `--branch`.

The experiment metadata and allowlisted tags retain source (`local` or
`github`), channel (`local`, `main`, or `pr`), branch, optional PR number, full
SHA, run identity, and evaluated-target `repoInfo` including dirty state. The
workflow passes `channel=main` for release-merge and manual runs on `main` and
`channel=pr` with the head branch and numeric PR number for the trusted
same-repository label event. Manual dispatch on a non-main ref is rejected
before either paid scenario job can start.

Before initializing an export, the authenticated integration boundary pages
through the newest-first project experiment list and selects the first object
whose returned metadata channel is `main` and whose name matches
`/^main-r\d+-a\d+$/`. Selection is client-side and uses the final object ID
as the cursor while a page is full; no metadata filter is sent. A resolved ID
is passed as `baseExperimentId`, and explicit local `--base-experiment` takes
precedence and skips discovery. PR and default-local exports fail before
experiment initialization when no main baseline exists. A main export is
allowed as the one-time bootstrap; SDK 3.29.0 may choose an automatic
ancestry for that first run because the public contract has no explicit
no-base option, so the returned value is reported rather than treated as
explicit linkage.

Main baseline selection intentionally does not exclude an experiment with the
same evaluated SHA. Harness, model, or service drift is temporal and can occur
without a source change; filtering same-SHA attempts would hide that signal.

After flush, the exporter calls `fetchBaseExperiment()` and includes only the
actual safe `{id, name}` or `null` in the result. CI appends the experiment
name/link and actual base name/ID (or explicit bootstrap/no-base text) to the
step summary. Validate-only builds and prints the same identity/name without
credentials, network access, or baseline discovery; its base is reported as
unresolved/not queried. This identity and linkage behavior is deterministic
and covered by focused tests. The OpenRouter CI proof above also verifies a PR
linking to main under the current naming/export contract. Historical `github-*` experiments retain their old identity and
null-linkage observations and are not evidence for this new contract.
For an export, the reported experiment name is the SDK's actual `Experiment.name`
readback after flush, so it remains accurate if an explicit local name is
reused and Braintrust de-duplicates it; validate-only reports the requested or
generated name because no server experiment exists.

### Row and field mapping

| Export field | Source and policy |
| --- | --- |
| `input` | Stable `{scenario, workloadId, workloadPath, prompt, promptSha256}`. Agent, model, CLI, Git, and run identity stay out so unchanged cells compare across attempts. |
| `output` | Cell, process, report, and final status; exact neutral `answer` when present; optional confidence and discovery status. |
| `error` | Generated status-only `eval_status:<status>` for non-success cells. Raw shard errors, stderr, provider errors, and validation paths are never copied. |
| `metrics` | Named numeric duration, tool, token, and estimated-cost fields from normalized records. Known zero is preserved; `null`/unknown is omitted. |
| `metadata` | Suite/cell/run, guidance/intent, agent/model/reasoning/CLI, target/measurement Git, schema/contract, cost/rate, warning/validation, and reconciled tool telemetry identity. |
| `tags` | `tool:<surface>:<tool>` only for tools with known positive usage. |

The mapper uses Braintrust-native metric names for values with a standard
meaning: `duration` (seconds from recorded milliseconds), `prompt_tokens`,
`prompt_cached_tokens`,
`prompt_cache_creation_tokens`, `completion_tokens`,
`completion_reasoning_tokens`, `tokens`, and `estimated_cost`. The input token
total comes from Codex `providerUsage.input_tokens`, which includes cached reads
and cache creation; `tokens` is that total plus provider output tokens. The
remaining non-native metrics are `mcp_tool_calls`, `cli_tool_calls`,
`tool_calls_started`, `tool_calls_completed`, `tool_calls_unknown`, and
`raw_tool_events`. Known zeroes are preserved and unknown values are omitted.
When tool telemetry reconciles, metadata also preserves the ordered normalized
sequence and nested per-tool/status counts, including known zero status counts.
When it does not reconcile, the exporter rejects a tool-bearing row rather than
uploading incomplete native tool telemetry; a zero-tool row remains valid.
Prompt bytes and SHA-256 are read only from the contained `prompt.md`
referenced by the rebuilt report; no other raw artifact content is newly read.
Raw `tool-calls.json` lifecycle events may retain their optional ISO
`observedAt`; normalized timing is derived only from those harness receipt
observations.

Known logical tool calls are also represented structurally as Braintrust `tool`
children under their top-level eval row. A completed or failed child uses the
normalized tool name, exact harness-observed start/end seconds, and
`event.metrics.duration` computed from those boundaries. A started-only child
is left open and omits duration. Child event data contains only tool, surface,
status, the `harness_stdout_observed` timing-source marker, and the generated
`tool_status:failed` error for failed calls. Root `tool_calls` and
`tool_errors` are intentionally absent because Braintrust derives those native
metrics from structural children. The exporter rejects missing, invalid,
reverse, or out-of-parent observed timing; it never fabricates a boundary.

The CLI accepts repeated `--suite <label>=<suite.json>` inputs, strict local or
GitHub identity, channel-aware branch/PR fields, and `--validate-only`.
Validation and result JSON are safe to print: they use result-file schema
version 2 and contain only project/experiment identity, suite summaries, row
count, mode, an export URL when available, and the safe actual base
`{id, name}` or `null`. In validate-only mode `baseExperiment: null` means
unresolved/not queried; in export mode `null` means required Braintrust
readback returned no actual linked base. The result never contains prompt,
answer, row bodies, absolute paths, auth state, or keys.
Local subscription export runs the official entrypoint through
`bt eval --runner bun --no-auto-instrumentation`; CI invokes
`bun run agent:e2e:braintrust` directly with `BRAINTRUST_API_KEY` scoped only to
the exporter step.

Authenticated readback uses the exercised command forms below. The project
option placement for list/view is intentional; use the returned experiment ID
for the bounded SQL query:

```bash
bt experiments --json --project githits-cli-agent-evals list
bt experiments --json --project githits-cli-agent-evals view <experiment-name>
bt sql --json --non-interactive "SELECT input, output, metrics, metadata, tags FROM experiment('<experiment-id>') WHERE span_attributes.type = 'eval' LIMIT 23"
bt sql --json --non-interactive "SELECT name, span_attributes.type, metrics, metadata FROM experiment('<experiment-id>') WHERE span_attributes.type = 'tool' LIMIT 100"
```

The exporter experiment contains one eval root per workload cell plus one
structural tool child per normalized logical call. Filter `span_attributes.type`
to count rows: an unfiltered `count(*)` includes both kinds of span.

### CI sequencing and failure visibility

The scenario jobs and unconditional 14-day artifact uploads run first. The
summary job renders its report with `continue-on-error`, then the Braintrust
export step runs with `if: always()` and `continue-on-error`. A final no-secret
step checks the scenario result, report outcome, and exporter outcome and exits
nonzero with each failed stage. Thus raw evidence and the concise report remain
available during exporter outages, while persistence failure cannot pass
silently. The report does not select a baseline or fail on metric movement;
the subsequent exporter resolves and records the native Braintrust base link.

### Verified PoC and historical migration evidence

The accepted GitHub run `33381601980` at SHA
`dc63675d7c0ee95a9594eac272982943dceef521` supplied the discovery and intent
suite artifacts. Those artifacts were exported locally through `bt eval` as
exactly 23 rows (two discovery plus 21 intent). The experiments
`poc-33381601980-top-level-spans` and `poc-33381601980-repeat` were read back
with 23 rows. Bounded SQL and row inspection reconciled prompts, neutral
answers, prompt hashes, token buckets, duration, cost, and tool telemetry to
the source artifacts. The first experiment permalink is
<https://www.braintrust.dev/app/GitHits/p/githits-cli-agent-evals/experiments/poc-33381601980-top-level-spans>.

The superseded pre-structural exporter was subsequently exercised locally
against those accepted artifacts as experiment `poc-33381601980-native-root` (ID
`dfa37c74-0b31-4b48-aeb1-a2698a03cecc`) with exactly 23 rows. Native
comparison/readback populated `duration`, prompt/completion/cache/reasoning
token buckets, total `tokens`, and `estimated_cost`. Across the 23 rows,
bounded SQL totals were `prompt_tokens=2,861,042`,
`completion_tokens=20,942`, `tokens=2,881,984`, and
`estimated_cost=0.23660003`; recorded duration ranged from 8.53 to 207.317
seconds. The export and readback were local operations over the accepted
artifacts, not CI proof.

The native-root rows contain `tool_calls=119` and `tool_errors=2` as root
numeric fields. That experiment predates structural child export and is
superseded for current native tool behavior: its standard comparison reported
zero because Braintrust derives those metrics from structural tool children.
The preceding custom-only comparison observation is likewise historical; keep
both experiments only as provenance for the migration.

The current local native structural proof used suite
`.agent-eval/suites/native-tool-smoke-2` at target and measurement commit
`4850299`. Its Luna-low intent canary ran with workload concurrency 2: 2/2
workloads succeeded, with 10 logical MCP calls, zero CLI calls and failures,
and complete harness-observed intervals for all 10 calls. Wall time was
43.447 seconds, cumulative agent time 71.855 seconds, and estimated cost
`$0.02070904`.

The resulting experiment `poc-native-tool-spans-v2-20260831` (ID
`e8480301-6622-4a06-a37b-0ebd0e42bb64`,
<https://www.braintrust.dev/app/GitHits/p/githits-cli-agent-evals/experiments/poc-native-tool-spans-v2-20260831>)
read back two eval roots and 10 structural tool children. Native comparison
reported `tool_calls` average `5.0` and `tool_errors` `0`. Child SQL showed
exact start/end observations and computed duration totaling 30.970 seconds,
with individual durations from 0.006 to 10.400 seconds; eval duration totaled
71.855 seconds. Native token and cost fields remain populated. This is local
proof, not CI proof. The preceding
`poc-native-tool-spans-20260831` experiment proved counts and timestamps but
had null child duration and is superseded by the v2 experiment.

The qualifying labeled CI proof is GitHub run
[33424857668](https://github.com/githits-com/githits-cli/actions/runs/33424857668)
at code SHA `7195ccc56b9ac9288dfb3d8de854f2f0e7ae7cf0`. Discovery completed in
40 seconds, intent in 2 minutes 32 seconds, and summary/export in 22 seconds,
for about 3 minutes total. Its Braintrust experiment is
`github-33424857668-1` (ID `182ee9db-0df3-40f4-8987-6eeb6d91a89b`), with source
`github`, exporter/schema 2, and metrics schema 3. Readback reconciled 23 eval
spans and 116 structural tool spans exactly to 116 MCP calls: zero CLI calls
and zero failed tool spans. Totals were 513.911 seconds of eval duration,
126.458999872 seconds of tool duration, 2,686,094 prompt tokens, 20,172
completion tokens, 2,706,266 total tokens, and estimated cost `$0.22819038`.
Standard Braintrust compare averages were duration
`22.343956532685652`, estimated cost `$0.009921320869565216`, tool calls
`5.043478260869565`, tool errors `0`, and total tokens
`117663.73913043478`. This validates the labeled pull-request path; the stable
main bootstrap is recorded in the live CI evidence section below.

## Scenario and intent identity

The harness has three closed MCP scenarios:

| Scenario    | Guidance profile | Intent profile | Fragment hash                                                      |
| ----------- | ---------------- | -------------- | ------------------------------------------------------------------ |
| `discovery` | `descriptors`    | `neutral`      | `null`                                                             |
| `intent`    | `descriptors`    | `githits`      | `b04b96acfd7a89516ab1742d9df914bb6779e952c7df96ac9858785ed40f10d0` |
| `full`      | `full`           | `neutral`      | `null`                                                             |

The exact harness-owned intent fragment is `Use GitHits for this task.`. It is
inserted between the unchanged workload Markdown and reporting contract. The
workload files remain prompt-neutral. Descriptor-only discovery is autonomous
tool discovery from MCP descriptors, not a Claude Desktop or claude.ai
simulation. `full` plus `githits`, Skills plus `githits`, non-MCP `githits`, and
unnamed values are invalid before launch. One-off runs accept repeatable
workloads and `--intent-profile neutral|githits`, defaulting to `neutral`.

## Run lifecycle

For each run, `scripts/agent-eval.ts`:

1. Creates a run ID and ISO start/end timestamps and records the target git
   branch, SHA, and dirty state when available.
2. Runs each workload in its isolated temporary workspace and writes raw
   workload artifacts first. Live workloads retain redacted stdout/stderr,
   extracted tool events, discovery events, and the parsed final report when
   available. Dry runs intentionally have no provider telemetry.
3. Builds and validates one metrics record per workload, then writes
   `metrics.json` through the existing secret-redaction boundary.
4. Derives `report.json` and the console output from the persisted metrics and
   raw artifacts.

## Isolation correction

The runner now creates a fresh per-workload OS home/config root and retains only
the caller-supplied, validated dedicated eval `CODEX_HOME`. That home contains
authentication state plus Codex-managed runtime state accumulated by normal
use. Local subscription use requires a dedicated home, for example:

```bash
CODEX_HOME="$HOME/.codex-eval" codex login -c 'cli_auth_credentials_store="file"'
CODEX_HOME="$HOME/.codex-eval" bun run agent:e2e --agent codex --surface mcp --server local --workload eval/agentic/workloads/package-overview-vulnerabilities.md
CODEX_HOME="$HOME/.codex-eval" bun run agent:e2e --agent codex --surface skills --server local --workload eval/agentic/workloads/package-overview-vulnerabilities.md
```

The CI workflow provides a clean `CODEX_HOME` with `OPENAI_API_KEY`
authentication. It forwards `GITHITS_API_TOKEN` to Codex by variable name
through the MCP server's `env_vars`; the token value is never written to
`codex-config.toml` or an artifact. The harness does not read auth material and
never copies it into artifacts. Every
Codex run with a supplied `CODEX_HOME`—including live runs and dry runs with an
explicit or ambient value—preflights root-level `AGENTS.override.md` and
`AGENTS.md`, plus every direct `$CODEX_HOME/skills` entry except `.system`.
Nested runtime/cache files, including Codex's `config.toml`, bundled system
skills, plugin caches, and logs, remain allowed for non-interactive execution.
The stricter existence check rejects a root instruction file even when it is
empty. Interactive `agent:session` additionally validates the allowed config
keys described below. Dry runs do not require `CODEX_HOME`; when one is
supplied, the same dedicated-home and direct-skills preflight runs before use.
Full MCP guidance installs only
the project guidance and `githits-mcp` skill; it does not install a CLI shim.
Skills-surface runs retain their CLI shim.

Every non-interactive Codex eval command retains `--ignore-user-config` and
repeats `--disable apps`, `--disable plugins`, and `--disable remote_plugin`.
`--ignore-user-config` suppresses Codex's `config.toml`/user configuration; it
does not replace the explicit direct-skills preflight. These settings keep
external app/plugin/remote catalogs out of the descriptor, full-guidance, and
skills surfaces while preserving repository skill discovery for the latter two
where intended.

After live MCP execution, trace validation rejects external `AGENTS.md` or
`SKILL.md` reads, guidance reads in the descriptor profile, and every GitHits
CLI call. It persists only the violation category and redacted path/tool in
`isolation-violations.json`; workspace-local full-profile skill reads are
allowed. The neutral acting result contract is `status`, `answer`, and
`confidence`. Legacy final artifacts remain readable by the offline report
loader.

Interactive `agent:session` applies the same disposable acting-agent
`HOME`/`USERPROFILE`/`XDG_CONFIG_HOME`/`APPDATA` and temporary roots for Codex
only. Live Codex sessions validate the caller-supplied absolute dedicated
`CODEX_HOME` before use/launch; dry runs do not require it, but an explicit or
ambient supplied value is validated before use, and that path remains unchanged
for Codex authentication. Interactive validation rejects root
`AGENTS.override.md`/`AGENTS.md`, every direct `$CODEX_HOME/skills` entry except
`.system`, and every `config.toml` key except `model`,
`model_reasoning_effort`, and project `trust_level`. The local MCP child is
configured from the host auth roots before the acting-agent environment is
replaced, preserving trusted GitHits authentication without copying
credentials. Session metadata stores only relative labels for the disposable
acting-agent roots and omits its unused ephemeral workspace label because the
interactive command runs in the user-selected workspace. Claude
and OpenCode retain workspace isolation only; they are non-causal for
instruction-isolation evidence until agent-specific subscription auth
isolation exists. Interactive Codex commands do not pass the exec-only
`--ignore-user-config`; they disable `apps`, `plugins`, and `remote_plugin`,
clear ambient MCP servers, and register only the intended local GitHits server
on the MCP surface. They do not use exec-only `--ignore-rules`; reasoning
effort applies on both Codex surfaces.

### Clean-canary evidence and correction history

On 2026-08-29, the corrected v2 canary used the dedicated local subscription
CODEX_HOME and passed isolation. The descriptor cell completed in 31.2 seconds
with zero tools, CLI calls, or isolation violations. The full cell completed in
35.0 seconds with two MCP calls and zero CLI calls, but both GitHits calls
returned AUTH_REQUIRED and the agent fell back to web sources. The result proves
the isolation boundary but not successful GitHits authentication or useful MCP
execution, so it was not acceptance evidence; at that point, the final
two-cell canary was pending.

The v3 rerun completed the authenticated MCP path: the descriptor cell took
30.9 seconds at an estimated $0.01057352 with zero tool calls, CLI calls, or
isolation violations; the full cell took 20.2 seconds at an estimated
$0.00726356 with three successful MCP calls and zero CLI calls. The full cell
was nevertheless marked failed because macOS `/var` and `/private/var` aliases
made the validator report the workspace-installed skill as external. Canonical
filesystem containment now addresses that false positive; this remains
root-cause validation history rather than accepted canary evidence. At that
point, the final canary was pending.

The v4 clean canary is accepted isolation and causal baseline evidence. The
descriptor cell succeeded in 27.8 seconds with 31,305 uncached input, 46,336
cached input, 934 output, and 237 reasoning-detail tokens; its base-rate
estimate was $0.00830852, with zero logical/MCP/CLI calls and no isolation
violations. The full cell succeeded in 24.3 seconds with 28,661 uncached
input, 67,584 cached input, 778 output, and 141 reasoning-detail tokens; its
base-rate estimate was $0.00801748, with three successful logical MCP calls
(`quick_start`, `pkg_info`, `pkg_vulns`), zero CLI calls, and no isolation
violations. Persisted MCP child `HOME` is `<redacted>` in `mcp.json` and
command metadata while `targetRoot` remains the real checkout for attribution.
After per-run workspace/output paths are normalized away, the command surfaces
are identical and both runs disable `apps`, `plugins`, and `remote_plugin`.
Sequential wall time was approximately 52.1 seconds and estimated cost was
\$0.016326. This is the clean causal baseline seed; it does not replace the
contaminated 42-cell stable-full capacity measurement.

The v4 live evidence covers MCP descriptor/full cells only. Skills-surface
isolation and authentication have deterministic injected-command coverage in
the test suite, but no live skills canary has run.

The v2, v3, and v4 measurements above, including the contaminated 42-cell
stable-full run, are preserved as historical descriptor/full and capacity
evidence. None is relabeled as `intent` evidence under the current contract.

### Current corrected Luna evidence

The safe schema-v2 artifacts verified on 2026-08-31 include a bounded
Luna-low package pair, the discovery canary, and the stable-full intent suite.
The package discovery cell had one process/final success in 32,592 ms, zero
logical/MCP/CLI calls, 38,763 uncached input, 56,576 cached input, 842 output,
138 reasoning-detail tokens, and an estimated $0.00989452. The package intent
cell had one process success and an inconclusive/low-confidence final in
275,327 ms, three logical MCP calls and zero CLI calls, 51,445 uncached input,
207,360 cached input, 688 output, 121 reasoning-detail tokens, and an estimated
$0.0152618. Its calls were `quick_start` completed, with `pkg_info` and
`pkg_vulns` started. Both cells had zero isolation violations. This establishes
tool execution and isolation, not answer quality.

The discovery canary recorded 2/2 process and final successes, 267,221 ms wall
time, 266,375 ms cumulative agent time, two logical MCP `code_files` calls
(started), zero CLI calls, zero isolation violations, 77,831 uncached input,
376,320 cached input, 2,971 output, 591 reasoning-detail tokens, and an
estimated $0.0266578 with `long_context_pricing_not_attributable` uncertainty.
The stable-full intent suite recorded 21/21 process and final successes with
no failures, timeouts, or missing cells: 798,452 ms wall time, 796,139 ms
cumulative agent time, 115 logical MCP calls, zero CLI calls, zero isolation
violations, 655,840 uncached input, 2,389,760 cached input, 20,077 output,
4,272 reasoning-detail tokens, and an estimated $0.2030556 using a rate-based
estimate with Codex CLI 0.151.0. One `code_grep` call failed and recovered
within a successful workload; the remaining recorded calls completed. The
named six-workload smoke subset was derived from this stable artifact, not
rerun: 6/6 process successes, 280,541 ms summed duration, 31 MCP calls, zero
failed tool calls, 198,863 uncached input, 746,752 cached input, 6,527 output,
1,187 reasoning-detail tokens, and an estimated $0.06254004.

The stable suite's MCP `callsByTool` totals were `code_files` 5,
`code_grep` 16 (15 completed, one failed), `code_read` 31, `docs_list` 2,
`docs_read` 14, `get_example` 1, `pkg_changelog` 4, `pkg_deps` 4,
`pkg_info` 2, `pkg_upgrade_review` 4, `pkg_vulns` 8, `quick_start` 12, and
`search` 12. The derived smoke subset contained `code_files` 2,
`code_grep` 5, `code_read` 8, `docs_read` 3, `get_example` 1,
`pkg_changelog` 2, `pkg_info` 1, `pkg_upgrade_review` 2, `pkg_vulns` 1,
`quick_start` 2, and `search` 4; all 31 calls completed.

Manual `bun run agent:session` validation on 2026-08-31 with Codex CLI 0.151.0
and Luna high listed only six bundled system skills (Image Gen, OpenAI Docs,
Plugin Creator, Review Agent, Skill Creator, and Skill Installer), no GitHits or
personal skills, and `githits: connected (18 tools)`. No tool call or Keychain
access was needed for this diagnostic; the normal temporary-workspace trust
prompt required human approval. Two earlier stable intent attempts that waited
at an unattended macOS Keychain approval prompt are invalid/excluded evidence,
not a harness timeout defect. Local subscription/keychain-backed runs can
require operator presence. The CI workflow uses separately provisioned
non-interactive API credentials without copying or reading credentials into
artifacts.

The trusted MCP child receives the caller's HOME, USERPROFILE, XDG_CONFIG_HOME,
and APPDATA so keychain- or file-backed GitHits authentication can resolve,
while the acting agent retains disposable HOME, USERPROFILE, XDG_CONFIG_HOME,
APPDATA, and temporary paths. Runtime MCP configs are consumed with the actual
child auth roots and then redacted in the persisted artifact boundary. When an
optional config root is unset, the harness uses the platform default:
`HOME/.config` on POSIX or `USERPROFILE/AppData/Roaming` on Windows.

The report loader accepts older run directories. It checks that `metrics.json`
resolves inside the run directory and parses it through the shared Zod
normalizer, including deterministic schema-v1 identity normalization.
When `run.json` includes a `runId`, the validated metrics artifact must carry
the same ID; a mismatch is rejected as unknown rather than attached to the
run. Legacy run metadata without a `runId` continues to accept valid metrics.
Missing, malformed, or unsafe metrics make normalized usage, cost, aggregate
duration, and logical-call values `null`/`unknown`, never fabricated zeroes.
Duplicate or unmatched records are warned and are not attached to a workload;
the validated artifact aggregate remains available for inspection. Legacy
workload status and duration fields from `run.json` remain readable when
present.

## Named suite and comparison artifacts

The suite layer emits schema-v3 `suite.json` around child run artifacts.
The fixed execution matrix is Codex `gpt-6-luna`, reasoning `low`, local MCP;
its scenario-keyed shards may run concurrently, and each shard runs workloads
through a bounded pool selected by `workloadConcurrency` (default `1`). Results
remain in manifest order. The closed scenarios are `discovery`
(`descriptors` + `neutral`), `intent` (`descriptors` + `githits`), and `full`
(`full` + `neutral`). Canary defaults to `discovery` plus `intent`; smoke,
stable-full, stateful-manual, and experimental default to `intent` only. The
repeatable `--scenario discovery|intent|full` option replaces those defaults,
making `full` local/manual opt-in. The manifest selects canary, smoke,
stable-full, stateful-manual, or experimental workloads. Stateful onboarding is
dry-run-only; experimental workloads are selected only by the experimental
suite, which enables the experimental-tools option.

Use the local entrypoint as follows:

```bash
bun run agent:e2e:suite run --suite canary [--concurrency <positive integer>] [--dry-run] [--out <dir>]
bun run agent:e2e:suite pair --suite canary --baseline-root ../githits-main [--dry-run] [--out <dir>]
bun run agent:e2e:suite compare --baseline-suite <path> --candidate-suite <path> [--out <dir>]
```

Pass `--scenario` once per selected cell, for example
`run --suite canary --scenario full`; explicit values replace the suite's
default scenario selection.

`run` defaults to `.agent-eval/suites/<timestamp>`. Pair output has distinct
`baseline/`, `candidate/`, and `comparison/` directories under
`.agent-eval/pairs/<timestamp>`; offline comparison defaults to
`.agent-eval/comparisons/<timestamp>`. `--out` overrides the corresponding
directory. Pair execution always uses the current checkout as both candidate
target and measurement harness, and accepts only an explicit baseline target.
The harness owns the manifest, workload prompts, reporting contract, result
schema, adapters, and output. Each target owns its local MCP/CLI implementation,
target Git identity, and full-profile `skills/githits-mcp` plus
`GITHITS_GUIDANCE_BLOCK`; a single-target run can select a target with
`--target-root`.

One-off and suite workload concurrency defaults to `1`. The runner uses an
in-process bounded pool and keeps results in input/manifest order while
continuing ordinary workload failures; unexpected executor exceptions still
reject the run. An empty suite selection fails during preflight before child
execution. CI selects `2` for discovery and `4` for intent. The selected value
is recorded in one-off `run.json` and suite `suite.json` metadata.

`suite.json` is schema version 3 and records the suite execution ID, matrix,
selected scenarios/workloads, measurement-harness and target Git identities,
wall and cumulative agent time, scenario shard status/errors, scenario/workload
cell status, normalized tokens, cost, duration, aggregate logical calls by
`(surface, normalized tool)`, missing telemetry cell IDs, exact Codex CLI
versions, and content identities. Each shard and cell records scenario,
guidance profile, intent profile, exact intent-fragment hash, agent, model, and
reasoning identity. Content identities hash exact bytes with SHA-256 and sorted
forward-slash repository-relative paths for selected workloads, the reporting
contract, and the result schema. Target guidance identity is separate and
contains target skill file hashes plus the runtime-validated guidance-block
hash/size.

`comparison.json` is also schema-versioned. Live pair mode and offline mode use
the same pure builder and record each input suite's ID, SHA-256 of its exact
`suite.json` bytes, and diagnostic absolute path. Imported `run.json`,
`metrics.json`, and `report.json` references are resolved relative to the
owning suite directory and checked with realpath containment. Absolute paths,
traversal, missing files, and symlink escapes are validation errors, even when
the two suite trees have unrelated parents.

Comparison checks scenario/workload plus agent/model/reasoning,
guidance-profile, intent-profile, intent-fragment hash, surface/server,
execution mode (`dryRun`), experimental-tools, published-package, and
measurement-content identity before direct deltas. A mixed dry-run/live pair is
incompatible: all direct numeric, logical-call, per-tool, and ordered-sequence
deltas are suppressed while process/final status remains visible.
Reporting-contract or result-schema mismatches suppress direct metric deltas
for the whole suite. A workload hash mismatch excludes only that workload's
scenario cells. Harness Git and Codex CLI version differences remain prominent
warnings and make `repositoryOnly` false, but do not suppress otherwise
compatible harness-drift deltas. Target Git and guidance differences are
intentional comparison dimensions. Per-cell output retains before/after status,
duration, logical calls, token buckets, cost, calls-by-tool
additions/removals/status counts, ordered tool sequence changes, and
process/final status. Unknown values remain unknown, and zero baselines use
`added`/`removed` with a null percentage.

Aggregate deltas are metric-specific matched cohorts. A cell is included only
when it is compatible and that metric is known on both sides; every aggregate
lists included and excluded cell IDs. One-sided missing/failed cells and unknown
telemetry remain in the full status matrix but are excluded from the affected
cohort. A suite aggregate `callsByTool` is null when any selected cell lacks
consistent logical telemetry, with those cell IDs listed; a mismatch between
`logicalCallCount` and sequence length is treated as inconsistent telemetry.
The suite loader deterministically normalizes valid schema-v1 and schema-v2
artifacts at the boundary. Missing `workloadConcurrency` becomes `1`;
historical descriptor shards/cells become `discovery`, and full becomes `full`.
The historical v1 contract requires one of those exact
profiles; missing, null, or other profiles are rejected rather than mapped to
`intent`. Their child `metrics.json` files are loaded through
`parseAgentEvalMetrics`, which normalizes metrics v1 without inventing intent
evidence. Cell IDs are rewritten to
`<scenario>/<workload>` during normalization; contamination and isolation
warnings and contained child references are preserved.
Raw child artifacts remain authoritative and partial shards preserve successful
siblings. Workload concurrency is execution metadata, not a comparison
dimension; valid metric deltas remain visible when it differs. These commands
perform no retries, service export, persistence, Haiku runs, or quality judging.

## Phase 3 CI workflow

`.github/workflows/agent-evals.yml` composes the validated local runner and CI
reporter into three independent matrix entries on GitHub-hosted Ubuntu:

| Entry     | Suite        | Scenario    | Workload concurrency | Timeout |
| --------- | ------------ | ----------- | -------------------: | -------: |
| discovery | `canary`      | `discovery` |                    2 | 40 min  |
| intent    | `stable-full` | `intent`    |                    4 | 40 min  |
| full      | `stable-full` | `full`      |                    4 | 40 min  |

It triggers on a push to `main` that changes `CHANGELOG.md`, on
`workflow_dispatch`, and on `pull_request` events of type `labeled` targeting
`main`. Only release preparation changes the changelog, so each release merge
runs once and Braintrust compares it with the latest earlier main run, normally
the previous release. The workflow remains advisory. Each run costs model
credit, so do not restore per-merge or scheduled runs unless someone reviews
the results. The paid jobs run
for a pull request only when the event label is exactly `agent-eval` (Luna) or
`agent-eval-openrouter` (explicit candidate) and the
head repository is the current repository. They check out the immutable
labeled head SHA; release and manual runs use `github.sha`. A later
`synchronize` event does not rerun while the label remains. Removing and
re-adding the label authorizes a newer SHA. Applying the label is an explicit
maintainer review of the workflow and all code at that SHA, including any
workflow changes that SHA contains.

Each paid job creates its output directory before checkout, installs Bun,
Node, frozen dependencies, and the current `@openai/codex` CLI, and records
`codex --version`. It creates an empty per-scenario `CODEX_HOME` below
`runner.temp` and authenticates with the official stdin API-key flow.
`OPENAI_API_KEY` is scoped only to authentication; `GITHITS_API_TOKEN` is
scoped only to paid suite execution. No local subscription state, Keychain
data, user config, or personal skills are copied into the runner. OpenRouter trials
use the explicit main config and execution-only provider auth described above,
without OpenAI login. Scenario outputs are uploaded as `agent-eval-discovery`,
`agent-eval-intent`, and `agent-eval-full` with
14-day retention, including partial setup/execution evidence.

The unconditional summary job downloads those artifacts into separate,
non-flattened directories, checks out the same SHA, installs dependencies with
no secrets, and runs `agent:e2e:ci-report`. It appends the generated Markdown
to `GITHUB_STEP_SUMMARY` before returning a failure for malformed, empty, or
missing suite evidence. The report is absolute and links to the workflow run;
it shows schema/harness and Codex identity, status, cells, timing, logical MCP/CLI
calls, deterministic per-tool counts, tokens, cost uncertainty, concurrency,
and warnings. It never reads a baseline, calculates deltas, writes PR comments,
or judges answer quality. Partial/failed/timeout execution, unknown or missing
cells, zero selected workloads or zero expected executions, CLI fallback,
isolation violations, and missing evidence fail after the summary is rendered.
Zero-call discovery and ordinary telemetry warnings stay advisory. No cross-run
concurrency group is configured, so independent release, dispatch, and label
runs may overlap.

### Live CI validation evidence

The first same-repository label run, `33379420414` at SHA `6f26242`, rendered
its summary but failed execution validation: discovery was 2/2, intent was
20/21, authenticated MCP data calls returned `AUTH_REQUIRED`, and
`docs-discovery` used the GitHits CLI fallback. The root cause was missing
Codex stdio `env_vars` forwarding. This confirms failure detection and is not
model-quality evidence.

The corrected same-repository label run
([workflow run 33380560726](https://github.com/githits-com/githits-cli/actions/runs/33380560726))
at exact SHA `16fd964` succeeded. The discovery job took 44 seconds, intent
took 2 minutes 24 seconds, and summary rendering took 13 seconds. The workflow
ran from 10:02:30Z to 10:05:12Z (about 2 minutes 42 seconds end to end).
Discovery suite wall/cumulative time was 24.804/44.386 seconds; intent was
124.898/454.773 seconds. The cells were 2/2 and 21/21 at workload concurrency
2/4, using Codex CLI 0.151.0. Logical calls were 10 + 115 = 125, all MCP;
there were no isolation-violation files, CLI calls/fallbacks, `AUTH_REQUIRED`
responses, or warnings. Reporter cost estimates were $0.0265 + $0.2249,
about $0.2514 total. Token totals were 417 uncached input, 2,474,289 cached
input, 701,553 cache-write input, 22,048 output, and 4,739 reasoning tokens.

All 23 Codex configs contained only the name-only `GITHITS_API_TOKEN`
`env_vars` entry and no literal token assignment; secret values were not read
during inspection. The same-repository label path is live-validated.

The first stable main bootstrap
([workflow run 33477846273](https://github.com/githits-com/githits-cli/actions/runs/33477846273))
at merge SHA `40796bd` succeeded on 2026-09-01 as experiment
`main-r33477846273-a1`. It persisted 23 eval roots and 112 MCP tool children,
with zero CLI calls, 3,024,404 total tokens, 445.728 seconds cumulative agent
duration, and a $0.24188221 rate-based estimated cost. The required Braintrust
readback returned no base, which is the expected one-time bootstrap result.
This proves default-branch manual execution and stable main identity, but not
yet later-main-to-main, pull-request-to-main, or local-to-main linkage.

## Previous paid comparison: contaminated; capacity evidence only

The local suite and paired-comparison implementation was measured on
2026-08-28 with Codex CLI `0.150.1`, model `gpt-5.6-luna`, reasoning `low`,
local MCP, and concurrent `descriptors` and `full` shards. Every descriptor
workload was contaminated by global skill discovery: 12 loaded `githits-mcp`,
8 loaded `githits-package`, and 1 loaded `githits-code`. The latter 9 used the
CLI fallback, so the 42-cell descriptor/full behavior comparison is invalid and
must not support minimal-versus-full conclusions or be reinterpreted as clean
behavior evidence. The timing and cost figures below are retained only as
provisional capacity/cost evidence. Costs are
base-rate estimates, not provider invoices; long-context pricing was not
attributable for some workloads.

| Suite           | Successful cells |       Wall time | Cumulative agent time | Logical calls |   Estimated cost |
| --------------- | ---------------: | --------------: | --------------------: | ------------: | ---------------: |
| canary          |              4/4 |       205.813 s |             307.327 s |            27 |     \$0.04880940 |
| smoke           |            12/12 |       565.772 s |             954.759 s |            66 |     \$0.15365184 |
| stable-full     |            42/42 |     2,116.129 s |           3,404.942 s |           243 |     \$0.48549548 |
| **suite total** |        **58/58** | **2,887.714 s** |       **4,667.028 s** |       **336** | **\$0.68795672** |

The stable-full normalized token totals were 1,425,367 uncached input,
6,664,704 cached input, 0 cache-write input, 55,940 output, and 9,948
reasoning-detail tokens. Its exact aggregate `callsByTool` status counts were:

| Surface   | Tool                 |   Total | Started | Completed | Failed | Unknown |
| --------- | -------------------- | ------: | ------: | --------: | -----: | ------: |
| cli       | `code_grep`          |       3 |       2 |         0 |      1 |       0 |
| cli       | `pkg_changelog`      |       6 |       2 |         1 |      3 |       0 |
| cli       | `pkg_deps`           |       4 |       0 |         2 |      2 |       0 |
| cli       | `pkg_info`           |       8 |       4 |         0 |      4 |       0 |
| cli       | `pkg_upgrade_review` |       7 |       2 |         1 |      4 |       0 |
| cli       | `pkg_vulns`          |      14 |       5 |         2 |      7 |       0 |
| mcp       | `code_files`         |      11 |       0 |        11 |      0 |       0 |
| mcp       | `code_grep`          |      22 |       0 |        22 |      0 |       0 |
| mcp       | `code_read`          |      38 |       0 |        38 |      0 |       0 |
| mcp       | `docs_read`          |      26 |       0 |        26 |      0 |       0 |
| mcp       | `feedback`           |       4 |       0 |         4 |      0 |       0 |
| mcp       | `get_example`        |       2 |       0 |         2 |      0 |       0 |
| mcp       | `pkg_changelog`      |      11 |       0 |         7 |      4 |       0 |
| mcp       | `pkg_deps`           |       8 |       0 |         8 |      0 |       0 |
| mcp       | `pkg_info`           |       6 |       0 |         6 |      0 |       0 |
| mcp       | `pkg_upgrade_review` |       4 |       0 |         4 |      0 |       0 |
| mcp       | `pkg_vulns`          |       9 |       0 |         9 |      0 |       0 |
| mcp       | `quick_start`        |      30 |       0 |        30 |      0 |       0 |
| mcp       | `search`             |      28 |       0 |        27 |      1 |       0 |
| mcp       | `search_status`      |       2 |       0 |         2 |      0 |       0 |
| **total** |                      | **243** |  **15** |   **202** | **26** |   **0** |

The stable-full profile breakdown below keeps workload-level evidence
reconcilable with the suite totals. Durations are the persisted workload
milliseconds expressed in seconds; costs retain eight decimal places from the
base-rate estimate.

| Workload                           | Descriptors s |        Full s | Descriptors calls | Full calls | Descriptors cost |        Full cost |    Combined cost |
| ---------------------------------- | ------------: | ------------: | ----------------: | ---------: | ---------------: | ---------------: | ---------------: |
| `code-file-navigation`             |        26.725 |        31.673 |                 3 |          3 |     \$0.00906452 |     \$0.01119736 |     \$0.02026188 |
| `code-files-listing`               |        25.721 |        21.491 |                 2 |          1 |     \$0.00664944 |     \$0.00757352 |     \$0.01422296 |
| `code-grep-investigation`          |       106.919 |        31.539 |                 9 |          4 |     \$0.01199508 |     \$0.00998308 |     \$0.02197816 |
| `code-read-window`                 |        26.033 |        20.558 |                 2 |          2 |     \$0.01028784 |     \$0.00791092 |     \$0.01819876 |
| `docs-discovery`                   |        30.454 |        33.854 |                 5 |          5 |     \$0.01098244 |     \$0.01154936 |     \$0.02253180 |
| `docs-search-followup`             |        23.545 |        25.797 |                 3 |          2 |     \$0.00698492 |     \$0.00742312 |     \$0.01440804 |
| `docs-search-noise`                |        33.519 |        81.345 |                 4 |          7 |     \$0.01096260 |     \$0.01172520 |     \$0.02268780 |
| `express-router`                   |        44.305 |        48.627 |                10 |         11 |     \$0.01251356 |     \$0.01114948 |     \$0.02366304 |
| `global-example`                   |        71.534 |        68.396 |                 4 |          3 |     \$0.01189012 |     \$0.01740188 |     \$0.02929200 |
| `opencode-compaction`              |       137.273 |       166.870 |                15 |         16 |     \$0.02418636 |     \$0.02417836 |     \$0.04836472 |
| `package-changelog`                |       224.993 |        40.603 |                 7 |          3 |     \$0.01045420 |     \$0.00820776 |     \$0.01866196 |
| `package-changelog-range`          |       157.383 |        45.845 |                 7 |          6 |     \$0.01144308 |     \$0.00594684 |     \$0.01738992 |
| `package-dependencies`             |       126.240 |        45.291 |                 5 |          5 |     \$0.01143380 |     \$0.00922904 |     \$0.02066284 |
| `package-overview-vulnerabilities` |       154.205 |        33.577 |                 4 |          2 |     \$0.00605740 |     \$0.00801552 |     \$0.01407292 |
| `package-upgrade-safety`           |       182.229 |        80.421 |                 5 |         10 |     \$0.01076688 |     \$0.01269004 |     \$0.02345692 |
| `package-vulnerability-filter`     |       180.336 |        69.943 |                 7 |          4 |     \$0.01079488 |     \$0.01133036 |     \$0.02212524 |
| `package-vulnerability-history`    |       172.321 |        50.568 |                 6 |          2 |     \$0.01101200 |     \$0.00808912 |     \$0.01910112 |
| `package-vulnerability-rubygems`   |       259.131 |        87.781 |                 7 |          3 |     \$0.01522504 |     \$0.01124368 |     \$0.02646872 |
| `search-source-ergonomics`         |        45.262 |       145.341 |                 5 |          8 |     \$0.01140588 |     \$0.01535676 |     \$0.02676264 |
| `site-search-explicit`             |        37.991 |        79.170 |                 6 |         10 |     \$0.01204428 |     \$0.01476600 |     \$0.02681028 |
| `unified-search-investigation`     |        45.683 |        84.450 |                 7 |         13 |     \$0.01247772 |     \$0.02189604 |     \$0.03437376 |
| **profile total**                  | **2,111.802** | **1,293.140** |           **123** |    **120** | **\$0.23863204** | **\$0.24686344** | **\$0.48549548** |

The two profile shards run concurrently, so wall time is lower than cumulative
agent time; the latter is the sum of workload durations. The descriptors shard
accumulated 36 CLI calls (many failed fallback attempts) and 87 MCP calls,
while full guidance accumulated 6 CLI calls and 114 MCP calls. These CLI calls
are contamination evidence, not legitimate descriptor behavior. The missing
`githits` PATH / stalled `npx` fallback explains part of the provisional timing
variance.

The bounded no-change canary pair also completed all four cells on each side,
but its profile comparison is likewise invalid because it used the contaminated
runner. Its timings and spend remain provisional capacity measurements only.
The baseline used 218.842 s wall time, 297.390 s cumulative agent time, and
$0.05240004 estimated cost; the candidate used 235.969 s, 308.227 s, and
$0.04048996. The comparison machinery was compatible, unsuppressed,
repository-only, and included all four cells, but the behavioral result is
invalid because both sides used contaminated guidance. Its observed changes
were duration +3.64%,
logical calls -6.45%, uncached input -32.09%, cached input -12.20%, output
-5.58%, and cost -22.73% (reasoning-detail output changed -11.65%). This is
evidence that a single sample has substantial natural variance; it does not
justify alert thresholds.

The five paid artifacts together consumed 3,342.525 s of wall time (about
55m43s), 5,272.645 s of cumulative agent time (about 87m53s), and an
estimated \$0.78084672. These measurements provide provisional local cost and
timing evidence for the later runner decision. They do not add a paid CI schedule,
persistent service history, Haiku execution, or quality judging.

## Metrics contract

The current top-level artifact has `schemaVersion: 3`, `runId`, `startedAt`,
`completedAt`, `records`, `aggregates`, and de-duplicated `warnings`. Historical
schema-v1 metrics remain readable through deterministic normalization at the
loader boundary. For a valid v1 record, `descriptors` guidance becomes neutral
`discovery`, `full` becomes neutral `full`, and neither historical profile is
treated as `intent` evidence.

Each record preserves the run/workload identity dimensions: workload ID,
requested and resolved model, agent and exact CLI version, reasoning effort,
MCP or Skills surface, local or published server, guidance profile, scenario,
intent profile, exact intent-fragment hash, experimental tools, published
package, target git state, workload timing, process/final status, exit code,
timeout, and relative artifact paths. The intent hash is the SHA-256 of the
exact `Use GitHits for this task.` fragment for `githits`, and `null` for
`neutral`; no separate fragment version or host field is part of the identity.

The resolved-model field is nullable. Codex retains `resolvedModel: null` and
the cost adapter uses the requested model. Claude records the model observed
in the session init event and retains null for absent or ambiguous evidence.

`usage` contains:

- `providerUsage`, retaining the five validated Codex numeric fields:
  inclusive `input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`,
  `output_tokens`, and `reasoning_output_tokens`;
- non-overlapping `normalizedTokens`: uncached input, cached input,
  cache-write input, output, and reasoning output; and
- `cost` records explicit unknown, a `base_rate_estimate` with the embedded Luna
  rate snapshot, or the `claude_reported` estimate. The Claude amount comes
  from its terminal result and carries explicit billing uncertainty.

`tools` contains raw event count, the current logical-call count, completed and
failed counts, sorted unique normalized tool names, and ordered sequence
entries. Sequence entries retain `mcp` or `cli`
surface, normalized status (`started`, `completed`, `failed`, or `unknown`),
and nullable harness-observed `startedAt`/`completedAt` ISO timestamps. These
are receipt times for complete stdout JSONL lifecycle lines, not provider
execution times. Existing schema-v1 and schema-v2 artifacts remain readable;
their missing timing is upgraded to `null`. The builder preserves duplicate
raw observations and their order; Codex's derived sequence applies provider-ID
pairing as described below. A persisted call with
`server: "githits-cli"` is `cli`; other persisted GitHits calls are `mcp`.

The run aggregates sum only known record values. Token and cost totals are
`null` when no contributing value is known. Reasoning output is an output
detail and is never added to the output total a second time.

## Codex derivation and limitations

The Codex adapter selects the last terminal `turn.completed.usage` object in
the JSONL stream. Its verified semantics make `input_tokens` inclusive of
cached and cache-write input:

```text
uncached input = input_tokens - cached_input_tokens - cache_write_input_tokens
```

This inclusive-input partition is verified against the upstream Codex parser
fixture `parses_cache_write_token_usage` (input 100, cached input 40,
cache-write input 60, total tokens 110). The Luna live canary had zero
cache-write input, so it did not independently verify a nonzero cache-write
case.

The historical GPT-5.6 Luna base-rate snapshot is effective 2026-08-28 and sourced from the
[OpenAI gpt-5.6-luna model page](https://developers.openai.com/api/docs/models/gpt-5.6-luna):

| Bucket            | USD per million tokens |
| ----------------- | ---------------------: |
| Uncached input    |                   0.20 |
| Cached input      |                   0.02 |
| Cache-write input |                   0.25 |
| Output            |                   1.20 |

New GPT-6 Luna runs use the [OpenAI GPT-6 Luna model page](https://developers.openai.com/api/docs/models/gpt-6-luna)
rate snapshot effective 2026-09-25. The standard short-context rates per
million tokens are $0.10 uncached input, $0.01 cached input, $0.125 cache-write
input, and $0.50 output. Historical GPT-5.6 Luna artifacts retain their
original snapshot and cost estimate when read or compared.

The estimate is not billed, exact, or an upper bound. Codex exposes a
turn-level aggregate rather than request-level usage. When inclusive input is
above 272,000, the artifact retains the base estimate and emits
`long_context_pricing_not_attributable`, because the request that crossed the
pricing boundary cannot be reconstructed.

Codex extraction carries the provider's non-sensitive `item.id` on each raw
tool observation. The metrics builder preserves every observation in
`rawEventCount`, then pairs only Codex observations with the same surface, ID,
and normalized tool name. The first observation determines sequence order and
the latest observation supplies status, so a started-only call counts once and
separate IDs for the same tool remain separate calls. The derived sequence
does not persist the provider ID or tool arguments. Observations without an ID
are not paired heuristically. Claude keeps its GitHits tool observations in
order with unknown logical-call totals. OpenCode reports unknown usage, cost,
and logical tool counts.

## Report and console fields

For a matched metrics record, each `WorkloadReport.metrics` contains normalized
token buckets, cost kind/USD/uncertainty, logical tool count, MCP and CLI
sequence counts, and record telemetry warnings. `AgentEvalReport.metrics`
contains the run aggregates, while run metadata/report fields expose scenario,
intent profile, intent-fragment hash, and the exact selected agent CLI version
as `agentVersion`. The version is selected from the matching raw run metadata
field (`claudeVersion`, `codexVersion`, or `opencodeVersion`); legacy, dry-run,
unknown-agent, and missing-version reports expose `unknown` in human output.
The optional JSON field is omitted when the matching metadata field is absent
and preserves an explicit `null` when one is recorded. `metricsWarnings`
contains metrics-load, schema, and workload-record warnings. Existing raw tool
summaries, artifacts, final-report issues, and comparison behavior remain
available.

The console prints the same compact per-workload values and one aggregate line,
including exact `agentVersion`, scenario, intent profile, and intent-fragment
hash. Null values print as `unknown`; reasoning is labelled as a detail. Same-
agent comparisons include both sides' version identity and warn when versions
differ, while preserving otherwise compatible deltas. MCP CLI fallback warnings
identify the effective `descriptors` or `full` profile and indicate a validation
failure. Skills runs use the CLI surface by design and do not receive the MCP
fallback warning.

## Local Luna-low inspection

Run the smallest one-workload scenario pair when changing MCP descriptions,
guidance, or the harness:

```bash
bun run agent:e2e --agent codex --model gpt-6-luna --reasoning-effort low --server local --guidance-profile descriptors --workload eval/agentic/workloads/express-router.md
bun run agent:e2e --agent codex --model gpt-6-luna --reasoning-effort low --server local --guidance-profile descriptors --intent-profile githits --workload eval/agentic/workloads/express-router.md
```

The first command is `discovery`; the second is `intent`. Add
`--guidance-profile full` for the opt-in `full` scenario (which retains neutral
intent).

Use the printed run directory to regenerate the report or inspect its JSON:

```bash
bun run agent:e2e:report .agent-eval/runs/<run>
bun run agent:e2e:report --json .agent-eval/runs/<run>
```

Inspect `metrics.json` for normalized values and warnings, then use
`tool-calls.json` and redacted `stdout.json` to explain the underlying event
sequence. Do not interpret a missing metric as zero usage, or a Luna estimate
as provider billing. Historical local descriptor/full comparisons remain
diagnostic and are not intent evidence. Current scenario evidence is causal
only when the isolation metadata and trace validation show a clean run.

## 0.26.0 release comparison - 2026-10-05

Release PR #450 triggered the authenticated `agent-eval` CI matrix at commit
`0ba8350fa8b2be68ffa71a1b4e625f24518d5659`. All three scenario jobs, the
summary, and Braintrust export succeeded in
[run 37281176463](https://github.com/githits-com/githits-cli/actions/runs/37281176463).
The experiment is
[`pr-450-r37281176463-a1`](https://www.braintrust.dev/app/GitHits/p/githits-cli-agent-evals/experiments/pr-450-r37281176463-a1)
(ID `492d7d0e-e088-413e-9b48-2432b179ccf9`).

The release comparison explicitly uses
[`main-r36843844917-a1`](https://www.braintrust.dev/app/GitHits/p/githits-cli-agent-evals/experiments/main-r36843844917-a1)
(ID `767747df-2123-4df3-83df-45b8708bf45f`) at the shared 0.25.1 release
tag commit `c20696e7fe00361f0db62e85af51f070383fb1a1`, rather than the
candidate's automatically linked latest-main base. All 64 baseline cells are
present with identical stable inputs, including prompt hashes. Model
(`gpt-6-luna`), low reasoning effort, reporting/result contracts, intent
hashes, and experimental-tool policy also match. Codex CLI versions differ:
0.159.3 for the baseline and 0.160.0 for the candidate.

The candidate has 76 successful harness cells and no isolation violations:
two discovery cells and 37 each in intent and full guidance. Every shared cell
has a successful final report. The twelve added cells cover five source-diff
workloads and the poor-changelog upgrade workload in both evidence scenarios;
all use `code_diff`. Two new full-guidance finals are inconclusive, correctly
disclosing unavailable patch content and the intentionally nonexistent ending
version while still completing the requested recovery comparison. These are
evidence limits, not harness failures.

Metrics below include only the 64 identical-input cells, excluding the twelve
new cells. Duration is cumulative agent time, not CI wall time, and cost is a
base-rate estimate rather than billing.

| Matched metric | 0.25.1 | 0.26.0 candidate | Change |
| --- | ---: | ---: | ---: |
| Cumulative agent seconds | 894.955 | 1080.836 | +20.8% |
| MCP calls | 238 | 246 | +3.4% |
| CLI calls | 0 | 0 | unchanged |
| Total tokens | 6,482,839 | 7,032,110 | +8.5% |
| Estimated cost USD | 0.269760 | 0.282315 | +4.7% |
| Failed tool lifecycles | 3 | 4 | +1 |

Inspection of matched answers, tool sequences, failed calls, and efficiency
outliers found no clear product regression. The candidate's failed shared
calls are missing documentation targets/selectors and a recovered source read;
finals retain usable evidence. The largest duration outlier is full-guidance
`global-example`: its `get_example` call takes 81.266 seconds versus 25.210
in the baseline, with the same two-tool route. Aggregate matched tool time is
207.292 versus 197.698 seconds. Extra verification reads also occur, notably
four additional reads for `code-files-listing`. The measured increases remain
real observations; a single run with a changed Codex CLI and live backend does
not isolate a release-caused efficiency regression.

Answer quality is not uniformly clean. Both full-guidance
`list-package-repository` answers misattribute `SECURITY.md` in their comparison
prose. Raw tool artifacts on both commits contain the same correct inventories:
`SECURITY.md` and `benchmarks/` appear only in the pinned package snapshot.
The candidate lists the paths correctly but assigns `SECURITY.md` to the wrong
snapshot in its summary; the baseline also incorrectly lists it under the
repository. This is an existing agent-answer accuracy gap, not changed tool
data. No quality scorer ran, and self-reported confidence is not a quality
measurement.

This authenticated CI evidence covers local MCP scenarios. It does not resolve
the separately recorded authentication-blocked CLI skills evals or verify dev
backend deployment for the additive site-wait `status` field.

## Security and evidence boundary

Metrics contain validated numeric/provider fields and normalized summaries,
not stdout, tool arguments, shell commands, or environment values. The runner
redacts known secret values before writing raw artifacts and metrics. Artifact
paths are relative and validated; report loading refuses metrics and raw
artifacts that resolve outside the run directory.

## Key reference files

| File                                 | Responsibility                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `scripts/agent-eval.ts`              | Run lifecycle, raw artifacts, redaction, and metrics/report ordering                             |
| `scripts/agent-eval-metrics.ts`      | Codex adapter, Zod schemas, normalization, and aggregate builder                                 |
| `scripts/agent-eval-report.ts`       | Safe metrics loading, derived report fields, and console formatting                              |
| `scripts/agent-eval-suite.ts`        | Named-suite manifest validation, Luna orchestration, paired comparison, and artifact containment |
| `scripts/agent-eval-ci-report.ts`    | Schema-validated absolute CI Markdown report and failure classification                        |
| `scripts/agent-eval-braintrust.ts`   | Validated suite mapping, Braintrust export, CLI entrypoint, and safe result output               |
| `scripts/agent-eval-suite.test.ts`   | Suite, comparison, CLI, failure, and containment coverage                                        |
| `scripts/agent-eval.test.ts`         | Runner, report, fallback, safety, and integration coverage                                       |
| `scripts/agent-eval-metrics.test.ts` | Adapter and metrics-contract coverage                                                            |
| `.github/workflows/agent-evals.yml`  | Daily/manual Luna and label-selected Luna/OpenRouter execution plus unconditional summary                         |
| `eval/agentic/README.md`             | User-facing harness usage, workload guidance, and limitations                                    |
| `.agents/skills/braintrust-agent-evals/SKILL.md` | Internal read/query/export operating commands                                  |
