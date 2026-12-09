# Rust Conversion of the GitHits CLI

## Problem and expected outcome

GitHits tools are implemented in TypeScript in this repository. The `githits`
CLI, its local stdio MCP server and `@githits/mcp` share that implementation,
but Rust programs cannot use it. A Rust program that wants to offer GitHits
tools has to re-implement their definitions and behaviour, and the copies
drift.

Expected outcome:

1. **A Rust `githits` CLI** that replaces the TypeScript one with the same
   commands, flags, environment variables, credentials and output. It is still
   installed and run with `npx githits@latest`.
2. **Rust libraries that hold the tool definitions and execution logic**, so
   another MCP server can embed GitHits tools directly:
   - use the library's tool definitions (names, descriptions, input schemas,
     annotations) to define its own MCP interface;
   - for open-source targets, run the tool through the library, which calls the
     GitHits public API with credentials the host supplies;
   - format results with the same formatters the CLI uses.

   The CLI's own MCP server is the first such host.
3. **Built on the GitHits public API** (`https://api.githits.dev`), not the
   GraphQL and REST endpoints the TypeScript CLI calls today. The conversion
   dogfoods the public API. Every gap the CLI hits is a gap an API customer
   would hit, and each tool must show its public API path is efficient.

Users see no change until cutover. No Rust artifact is released before then.

## Verified current state

| Fact | Evidence |
| --- | --- |
| The TypeScript implementation is ~82k lines (`src` 29k, `packages/core-internal` 17k, `packages/mcp` 36k) plus 20k lines of scripts and ~150k test lines | `wc -l` over non-test/test `.ts` files, 2026-12-07 |
| ~200 PRs and +104k/−33k lines in `src` and `packages` merged in the last 90 days | `git log --since=90.days --first-parent main` |
| TypeScript tools call the package/source GraphQL service and backend REST directly, with OAuth access tokens or personal API tokens | `docs/implementation/config.md`, `docs/implementation/auth.md` |
| The public API has a route for every CLI/MCP tool. `research` and target resolution are experimental routes; `quick_start` is local guidance | Public API reference (v1) |
| Existing TypeScript OAuth logins work through the public API in production and development. Personal tokens remain unverified. | Authenticated comparisons in [#599](https://github.com/githits-com/githits-cli/pull/599) and [#600](https://github.com/githits-com/githits-cli/pull/600) |
| Public `research` is one blocking request (210-second deadline) without progress. The TypeScript CLI shows live progress by sending progress-correlation headers to the backend `/ask` endpoint | Public API reference; `packages/core-internal/src/services/agentic-ask-service.ts`, `progress-request.ts` |
| The [public API parity work](#public-api-parity) owns the remaining `pkg info` gaps and the approved batch operation. | Field contract and comparisons in [#597](https://github.com/githits-com/githits-cli/pull/597) and [#600](https://github.com/githits-com/githits-cli/pull/600) |
| TypeScript `grep` and `list` cap `wait_timeout_ms` at 210000 to match the public API. | CLI and MCP validation and public API reference |
| `npx githits@latest` is the documented run path in `init`, skills and the MCP registry entry | `src/commands/init/init.ts` (`AGENT_SAFE_CLI`), `server.json` `runtimeHint: "npx"` |
| The `ci / Rust` job runs on every PR and passed on `main`. Adding it to the required checks ruleset is pending user action. | `.github/workflows/ci.yml` and the [main Rust job](https://github.com/githits-com/githits-cli/actions/runs/48059610582/job/147453954480) |
| Smoke suites support a `pkg_info` subset against a compiled CLI or a native binary. The CLI smoke can also compare text, JSON and MCP between those launch targets. | [Rust workspace checks](../implementation/rust-workspace.md#local-checks) |
| TypeScript and Rust report response status, duration and bytes for successful requests under `GITHITS_DEBUG`. | [#599](https://github.com/githits-com/githits-cli/pull/599) |
| Credentials live in the OS keychain via `@napi-rs/keyring` (chunked on Windows) or in files under `~/.config/githits`, keyed by MCP URL | `docs/implementation/auth.md`, `src/services/auth-storage.ts` |

## Scope

In scope: the Rust CLI and local MCP server at full parity; the embeddable
Rust tool libraries; additions or v2 endpoints in the public API where the
CLI needs them; npm distribution that keeps `npx githits@latest`; moving
`@githits/mcp` consumers to the Rust libraries.

Non-goals:

- Porting dev tooling in `scripts/` (evals, smoke runners, plugin
  generation). It stays TypeScript and drives the Rust binary as a black box.
- New tools or output changes during the conversion. Behaviour changes land in
  TypeScript first, as today, and the Rust side follows.
- Merging other GitHits CLIs into this one. That is later work and is not
  planned here.

## Decisions

1. **Output shape stays the same.** Rust CLI `--json` and MCP `format: "json"`
   emit the same shapes as TypeScript, and text output follows the same
   formatters. Running both CLIs with the same parameters must produce the
   same output, so equality is the parity test.
2. **Research progress.** Either the public API gains a progress mechanism
   (addition or v2), or the Rust CLI keeps calling the backend directly for
   research, as the TypeScript CLI does today. Chosen when research is ported.
3. **Cutover is expected to be a major version.** It is confirmed at the
   cutover phase.
4. **Development is trunk-based** in this repository. Small PRs go to `main`,
   and Rust code ships nowhere until cutover. Rejected alternatives:
   - A long-lived Rust branch. Rust and TypeScript files never conflict
     textually, so syncing `main` adds nothing and behaviour drift stays
     invisible. It also ends in an unreviewable merge.
   - A separate repository. It separates the Rust code from the TypeScript
     behaviour and tests it must match.
   - A Rust core inside the TypeScript CLI via native Node bindings. It has the
     same per-platform binary packaging as a native CLI, plus an FFI boundary.
5. **The public API's v1 schedule does not wait for the CLI.** CLI needs land
   as v1 additions or, where a reshape is needed, v2 endpoints.

## Target architecture

```
                      GitHits public API
                              ^
                              | HTTPS, host-supplied bearer token
   githits-api      typed public API client (async; no fs, env or keychain)
                              ^
   githits-tools    tool definitions, input parsing and validation,
                    execution via githits-api, text and JSON formatters
          ^                                   ^
   githits binary                      other MCP hosts
   (clap CLI, stdio MCP, credential     (embed githits-tools; register its
    storage, login, config, init)        definitions; run OSS targets through
                                         it with their own credentials)
```

Ownership:

- **`githits-api`** owns the HTTP contract with the public API: requests,
  response types, problem responses, timeouts, diagnostics. It takes the base
  URL and a credential provider from its caller. It mirrors today's
  `packages/core-internal`.
- **`githits-tools`** owns everything a host needs to offer a tool: name,
  description, input schema, annotations, parsing and validation, execution
  through `githits-api`, and one formatter per tool, with color and width as
  inputs. It mirrors today's `packages/mcp`.
  - Definitions are exposed neutrally: plain data plus JSON Schema as
    `serde_json::Value`. They are not tied to one MCP library version, so a
    host can register them with whichever MCP library it uses.
  - Parsed requests expose their target, so a host can decide which calls it
    sends through the library.
- **The `githits` binary** owns host concerns: argument parsing, the stdio MCP
  server (`rmcp`), local credential storage and login, config paths, init and
  setup, update checks. It mirrors today's root `src/`.
- **The `rmcp` adapter** lives in the binary until a second host needs it.
  Then it moves to its own crate.
- **Licence:** all crates are Apache-2.0, like this repository.
- **Crate naming:** names are provisional. Publishing to crates.io is decided
  at the distribution phase.

Drift control until cutover:

- TypeScript remains the source of truth.
- A side-by-side comparison runs both CLIs, and both MCP servers, on the same
  inputs and diffs their output after normalising volatile fields. Differences
  are either Rust bugs or public API gaps.
- It extends the CLI/MCP JSON parity pattern already in `cli-smoke.ts` and
  `scripts/mcp-call.ts`. The smoke suites keep checking auth handling and
  structure.

CI:

- One Rust job is added to the reusable CI workflow. It runs on every PR beside
  the TypeScript jobs.
- No path filtering. TypeScript CI takes about 2 minutes and the jobs run in
  parallel, so gating would save little, while every required check would need
  a skip-safe variant.
- Add path gating only if measured Rust CI time makes unrelated PRs noticeably
  slower.

## Assumptions and unknowns

| Item | Status | Resolved by | Latest phase |
| --- | --- | --- | --- |
| The public API accepts personal tokens | Existing TypeScript OAuth logins work in production and development. Personal tokens remain unverified. | One authenticated public API call with a personal token | Host features |
| Rust reads the Keychain entries the TypeScript CLI wrote | Verified with the native macOS Keychain adapter and existing production and development logins. Windows chunking and Linux secret service remain in the host-features phase. | Authenticated release-binary package-info calls | Host features |
| Config field validation matches TypeScript for incorrectly typed `auth` and `auth.storage` | Decide whether to fix TypeScript accepting a non-table `auth` value, such as a TOML date, before matching its behavior. | Port config parsing and validation. | Host features (phase 5) |
| The public API path is efficient enough for each tool | Single-target and batch `pkg info` measured. Other tools remain unverified. | [Single-target timings](https://github.com/githits-com/githits-cli/pull/599) and [batch timings](https://github.com/githits-com/githits-cli/pull/600). Measure each tool as it is ported. | Each tool port |
| The public API data covers every field each TypeScript tool shows | Known [public API gaps](#public-api-parity) for `pkg info` and `grep`; others unknown | Field contract table per tool | Each tool port |
| Porting rate and total effort | Unknown | Spike part 2 report | Spike part 2 |
| An external host can embed `githits-tools` without depending on the binary | Verified by the spike part 1 embedding test. | `crates/githits-tools/tests/embedding.rs` | Spike part 1 |
| The native binary and npm package must report one version from a single source | Version source undecided | Distribution design | Distribution (phase 6) |

## Cross-cutting considerations

- **Security.** Tokens are never logged or shown in errors, and Rust credential
  types redact in `Debug`. Credential storage keeps today's locations and MCP-URL
  namespaces, so existing logins carry over without migration. The libraries
  never read credentials themselves; hosts supply them.
- **Performance.** Each ported tool records end-to-end latency, request
  duration and response bytes against the TypeScript baseline using the
  [spike measurement method](#phase-2-spike-part-2-grep-and-gono-go). Public API data-group selection replaces the TypeScript `@include`
  field controls, and tests assert which groups each output mode requests.
- **Compatibility.** Same commands, flags, environment variables
  (`GITHITS_ENV`, URL overrides, `GITHITS_API_TOKEN`, `GITHITS_DEBUG`), config
  paths and credential namespaces. A new `GITHITS_PUBLIC_API_URL` override
  follows the existing one-override-per-service rule.
- **Migration and rollback.** Before cutover, rollback is reverting PRs. At
  cutover the npm package switches to launching the native binary in one
  release; rollback is publishing the previous TypeScript build as a new
  version.
- **Testing.** Rust unit tests inject the API client behind a trait (repository
  rule: mock at the interface). API client tests use small response bodies
  recorded from the development API. The side-by-side comparison is the parity
  gate, and the smoke suites run against the Rust binary. An OpenAPI contract
  test is added once the public API publishes its reference document.
- **Operations.** The public API becomes a dependency of every CLI command.
  Its availability monitoring must exist before cutover.
- **Documentation.** A new `docs/implementation/rust-workspace.md` records
  crate ownership, the embedding contract and build/test commands from spike
  part 1 on. `AGENTS.md` gains the Rust commands. Each phase updates the docs
  it makes durable.
- **Release fragments.** The Rust crates ship nothing before cutover and need
  no `changes/` fragments. Changes to published TypeScript surfaces still need
  them, per `changes/README.md`: for example spike part 1's success diagnostics
  line (CLI) and the smoke-test option on the `@githits/mcp/smoke-test` export.

## Phase map

| # | Phase | Outcome | Depends on |
| --- | --- | --- | --- |
| 1 | Spike part 1: workspace, library boundary, `pkg info` | `pkg info` works through the public API from the Rust CLI, its MCP server and an embedding test host; efficiency measured; Rust CI live | none |
| 2 | Spike part 2: `grep` and go/no-go | Rust `grep` with preparation works; measured porting rate, efficiency and public API gap list; go/no-go | 1 |
| 3 | Shared tool definitions | Tool descriptions and guidance text have one source both implementations read; the side-by-side comparison covers every ported tool | 2 (go) |
| 4 | Tool port | All tools ported in vertical slices, each matching TypeScript output; public API gaps closed; research progress decided | 3; public API additions |
| 5 | Host features | Login, refresh, logout, status, settings, doctor, update check, init and setup work in Rust | 3 |
| 6 | Distribution | npm package launches per-platform native binaries (macOS, Linux, Windows); release pipeline rehearsed without publishing | 4, 5 |
| 7 | Cutover | Short TypeScript freeze; the Rust release replaces the TypeScript CLI, expected as a major version; TypeScript CLI code removed | 6; public API generally available |
| 8 | Library consumers | `@githits/mcp` consumers can move to the Rust libraries; `@githits/mcp` deprecation decided | 7 |

Rust `pkg info` moves to the approved batch operation and selected evidence when
the public API deploys them. Both are Phase 4 dependencies for closing its gaps.

Cutover requires output that backs every Rust tool descriptor claim. Close the public API gaps or revise the shared descriptors before shipping.

### Public API parity

The public API parity plan owns the open gaps. Approved package-info additions
expose license provenance, skipped-release reasons, registry repository, advisory
history, recent changes and security coverage gaps behind selectors. The approved
`POST /v1/packages/batch` operation returns per-facet partial results. The
approved grep additions expose target resolutions, path warnings and indexing
estimates behind selectors. These fields remain gaps until deployment.

Each tool's field contract table feeds the public API work, so gaps can close
while later tools are ported. Phases 4 and 5 can run as parallel lanes.
Phases 3–8 get tactical detail at reorientation.

## Phase 1: Spike part 1, workspace, library boundary and `pkg info`

The workspace and Rust CI are live. The embeddable `pkg_info` tool uses the
public API with the existing TypeScript login in both environments. The release
binary and stdio MCP support single-target and ordered batch lookups. Comparison
and performance evidence is recorded in [the workspace PR](https://github.com/githits-com/githits-cli/pull/597),
[the binary PR](https://github.com/githits-com/githits-cli/pull/599) and
[the batch PR](https://github.com/githits-com/githits-cli/pull/600). See
[Rust workspace](../implementation/rust-workspace.md) for the embedding contract,
credential lookup and checks.

## Phase 2: Spike part 2, `grep` and go/no-go

**Outcome.**

- Rust `grep` (CLI and MCP) works through the public API, including the
  preparation flow: bounded first-page wait, preparation-required response
  with recovery guidance, wait expiry, and continuation cursors.
- Output equals TypeScript's except listed gaps.
- The spike ends with a go/no-go report.

**Why grep.** It is a frequent, latency-sensitive agent tool. Its preparation
flow covers the indexing-wait behaviour other discovery tools share, so it
tests efficiency and the hardest output behaviour early.

**Known gaps before coding.** Wait parity covers 0–210000 ms after the TypeScript
cap change. The Rust CLI and MCP must reject larger waits with a validation
error. Target resolutions, path warnings and indexing estimates remain
[public API gaps](#public-api-parity) until their approved selectors ship.

**Steps.**

1. **Field contract table.** Map each field consumed by CLI and MCP text and
   JSON to its public API source or a gap. Include package targets that expand
   into repository and documentation-site evidence. Put the table on the PR.
2. **Increment 2a: client and models.**
   - The grep operation in `githits-api`.
   - Response models for repository and site hits, preparation and
     continuation.
   - Mock HTTP wire tests for: preparation required; recovery guidance;
     wait expiry; continuation without renewed preparation.
3. **Increment 2b: tool and output.**
   - The `grep` definition, validation, execution, and text and JSON formatters
     in `githits-tools`, ported from `packages/mcp/src/shared/grep-*.ts` and
     `packages/mcp/src/tools/grep.ts`, dropping the parts the public API now
     owns.
   - The CLI command and MCP tool.
4. **Comparison and smoke.**
   - Run pinned grep cases back to back through both implementations and the
     smoke subset. Compare CLI text, JSON and MCP with fixed width and color.
     Compare explicitly listed refreshing values for presence and type, and
     report public API gaps as known differences.
   - Grep smoke assertions that replay hits through `read` are separated from
     the grep subset and run once `read` is ported.
5. **Measure** an already-prepared package-scoped and repository-scoped pattern,
   each compact and `--json`. Use the release-built Rust binary and built
   TypeScript CLI under Node. Take 20 warm production runs per case and report
   end-to-end p50/p95, request count, duration and response bytes, plus Rust
   binary size. Time one cold target as evidence, since preparation may finish
   within the wait.

Estimate 2a and 2b before starting. Ship them as one PR if they fit within
~2k implementation lines together, otherwise as two.

**Report.** The [spike report](https://github.com/githits-com/githits-cli/pull/603#issuecomment-7523496116)
contains the comparison, measurements and go/no-go recommendation. The user
decides whether to proceed.

- Porting rate: Rust lines and lane-days per TypeScript line, from both parts.
- Efficiency for both tools.
- Public API gap list, each marked addition or v2, with its status.
- A recommendation to go, go with changes, or stop.

**Acceptance.**

- Mock wire tests cover the four preparation cases above.
- The grep comparison and smoke subset pass, except listed gaps.
- The report exists and answers each item above.
- The user decides go/no-go.

## Phase-boundary reorientation

After each merged increment, run `/next-steps` against `origin/main`. It
reconciles this plan with what shipped, re-checks assumptions and decisions,
and adds detail only for the next one or two phases. Phase 3 is detailed only
after the spike's go decision.

## Not handling (in the spike)

- **Token refresh, browser login, logout.** Stored tokens and
  `GITHITS_API_TOKEN` are enough to measure the public API path. The
  host-features phase ports the full flow.
- **Windows credential chunking and Linux secret-service.** The spike runs
  on macOS, and CI tests use a fake store.
- **MCP progress notifications.** `pkg_info` has none, and grep preparation
  is bounded by its wait parameter.
- **Distribution and release.** The per-platform npm pattern is well
  established and adds no spike signal.
- **Other tools, init and setup, settings, update checks.**

## Completion and cleanup

The programme ends when phase 8's outcome is reached, or when its remaining
phases move to the backlog by user decision. Before this plan is deleted:

- crate ownership, the embedding contract, and build and release procedures
  move to `docs/implementation/`;
- deferred items move to `docs/plans/open-backlog.md`.

The plan is deleted in the final increment's PR.
