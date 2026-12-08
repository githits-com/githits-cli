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
| The public API accepts the same bearer tokens and forwards them to the same services the TypeScript CLI calls | Public API reference; not yet confirmed by a live call (see assumptions) |
| Public `research` is one blocking request (210-second deadline) without progress. The TypeScript CLI shows live progress by sending progress-correlation headers to the backend `/ask` endpoint | Public API reference; `packages/core-internal/src/services/agentic-ask-service.ts`, `progress-request.ts` |
| Public package info returns selectable data groups. It lacks fields the TypeScript `pkg info` shows, including license provenance (kind, scope, status), registry repository, security-assessment completeness and reasons, and native advisory history | `packages/core-internal/src/services/package-intelligence-service.ts` (package summary query) vs the public API package-info reference |
| TypeScript `grep` accepts `wait_timeout_ms` up to 300000; public `grep` rejects values above 210000 | `packages/mcp/src/tools/grep.ts` (schema) vs the public API grep reference |
| `npx githits@latest` is the documented run path in `init`, skills and the MCP registry entry | `src/commands/init/init.ts` (`AGENT_SAFE_CLI`), `server.json` `runtimeHint: "npx"` |
| Required PR checks are the TypeScript CI jobs and Gitleaks; a PR run takes about 2 minutes | Repository "Required checks" ruleset; last five `pr.yml` runs |
| Smoke suites take a launch target (`--cli-entry`, run under Node), have no case filter, and require the complete tool catalog. `cli-smoke.ts` already compares CLI `--json` with MCP `format: "json"` through `scripts/mcp-call.ts` | `scripts/smoke-launch-target.ts`, `scripts/cli-smoke.ts`, `scripts/mcp-smoke.ts`, `packages/mcp/src/smoke-test.ts` |
| `GITHITS_DEBUG` diagnostics from the shared transports cover failures and rate limits, not successful requests | Shared GraphQL transport in `packages/core-internal/src/shared/` |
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
| CLI login tokens and personal tokens work through the public API | Existing TypeScript OAuth logins work with the public API in production and development. Personal tokens remain unverified. | Authenticated package-info calls | Spike part 1 |
| Rust reads the Keychain entries the TypeScript CLI wrote | Verified with the native macOS Keychain adapter and existing production and development logins. Windows chunking and Linux secret service remain in the host-features phase. | Authenticated release-binary package-info calls | Host features |
| Config field validation matches TypeScript for incorrectly typed `auth` and `auth.storage` | Decide whether to fix TypeScript accepting a non-table `auth` value, such as a TOML date, before matching its behavior. | Port config parsing and validation. | Host features (phase 5) |
| The public API path is efficient enough for each tool | Unknown; the gateway adds a network hop | Spike measurements, then each tool port | Each tool port |
| The public API data covers every field each TypeScript tool shows | Known gaps for `pkg info` and `grep` (above); others unknown | Field contract table per tool | Each tool port |
| Porting rate and total effort | Unknown | Spike part 2 report | Spike part 2 |
| An external host can embed `githits-tools` without depending on the binary | Designed for; unproven | Embedding test in spike part 1 | Spike part 1 |
| The native binary and npm package must report one version from a single source | Version source undecided | Distribution design | Distribution (phase 6) |

## Cross-cutting considerations

- **Security.** Tokens are never logged or shown in errors, and Rust credential
  types redact in `Debug`. Credential storage keeps today's locations and MCP-URL
  namespaces, so existing logins carry over without migration. The libraries
  never read credentials themselves; hosts supply them.
- **Performance.** Each ported tool records end-to-end latency, request
  duration and response bytes against the TypeScript baseline (method in spike
  part 1). Public API data-group selection replaces the TypeScript `@include`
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

Cutover requires output that backs every Rust tool descriptor claim. Close the public API gaps or revise the shared descriptors before shipping.

Public API additions start in phase 1. Each tool's field contract table feeds
the public API work, so gaps close while later tools are ported. Phases 4 and
5 can run as parallel lanes. Phases 3–8 get tactical detail at reorientation.

## Phase 1: Spike part 1, workspace, library boundary and `pkg info`

The workspace, Rust CI job and embeddable `pkg_info` implementation land in
the first PR. The second PR adds the binary, TypeScript request diagnostics,
smoke coverage, and the cross-implementation measurements. The durable crate
and embedding contract is in [Rust workspace](../implementation/rust-workspace.md).

**Outcome.**

- A release build of the Rust CLI runs `pkg info` (text and `--json`), and its
  stdio MCP server runs `pkg_info`. Both reach the public API with the
  credentials the TypeScript CLI already stored.
- An embedding test proves another host can register and run the tool using
  only `githits-tools`.
- Output equals the TypeScript CLI's for the same parameters, except fields
  the public API does not expose yet. Each of those is listed and filed as a
  public API addition.
- Efficiency against the TypeScript baseline is measured.
- Rust CI runs on every PR.

**Steps.**

1. **Field contract first, before any Rust code.** Write a table mapping every
   field the TypeScript `pkg info` compact, verbose and JSON outputs consume to
   a public API data group, or to "missing". Missing fields become public API
   additions. The table goes in the PR description.
2. **Workspace.**
   - Root `Cargo.toml` with members under `crates/`.
   - `rust-toolchain.toml` pinned to a current stable release, with
     `rust-version` declared.
   - Workspace lints: `unsafe_code = "forbid"`, clippy `-D warnings`.
   - `deny.toml` licence allowlist.
   - Root `.gitignore` adds `target/`.
3. **CI.** A `Rust` job in `.github/workflows/ci.yml` runs fmt, clippy, tests
   (cargo-nextest) and cargo-deny, with a cargo cache. After its first green
   run on `main`, ask the user to add it to the "Required checks" ruleset (a
   repository setting change).
4. **`githits-api`.**
   - Async `reqwest` (rustls) client.
   - Base URL from `GITHITS_ENV` / `GITHITS_PUBLIC_API_URL`, resolved by the
     binary and passed in. Bearer token from an injected credential provider.
   - One operation: `GET /v1/packages/{registry}/{name}`, with data-group
     selection and an optional version.
   - Problem responses map to a typed error: unauthenticated, not found,
     invalid request, rate limited, upstream failure, network.
   - Every request, successful or not, reports method, path, status, duration
     and response bytes to an injected diagnostics sink, never headers. The
     binary prints them under `GITHITS_DEBUG`.
5. **`githits-tools`.**
   - The `pkg_info` definition: name, description and input schema copied from
     the TypeScript descriptor for now, plus annotations.
   - Input parsing and validation, including package specs.
   - The data groups each output mode needs.
   - Execution through `githits-api`.
   - The text formatter ported from
     `packages/mcp/src/shared/package-summary-response.ts`, and the identical
     JSON shape. Fields from the gap table render as absent.
   - Shared tool error codes, details, and text and JSON rendering come from
     `githits-tools`. The binary supplies recovery instructions for local
     credentials and command syntax for a version retry.
6. **`githits` binary.**
   - clap `pkg info`.
   - `mcp start` serving the tool over stdio with `rmcp`.
   - Read-only credential lookup: `GITHITS_API_TOKEN`, otherwise the stored
     login from the keychain or file storage under the current MCP-URL
     namespace (`src/services/auth-storage.ts`, `keychain-auth-storage.ts`,
     `mode-aware-file-auth-storage.ts`).
   - An expired token produces "run `npx githits@latest login`". No refresh
     yet.
7. **Embedding test.** An integration test outside the binary crate uses only
   the public API of `githits-tools`:
   - lists the definitions and registers `pkg_info` in a minimal test host;
   - runs it against a mock API client;
   - formats the result.

   This proves the library boundary the outcome requires.
8. **TypeScript measurement hook.** The shared GraphQL and REST transports
   print a `GITHITS_DEBUG` line on success as well as on failure, using the
   same fields as the Rust client. This is a small, permanent diagnostics
   improvement.
9. **Side-by-side comparison and smoke subset.**
   - Add a native launch target to `scripts/smoke-launch-target.ts`.
   - Add a case filter to `cli-smoke.ts` and `mcp-smoke.ts`.
   - Add an expected-tools option to `packages/mcp/src/smoke-test.ts`, so the
     catalog and `quick_start` assertions check only the tools the binary
     provides.
   - Full-suite defaults stay unchanged.
   - Add a comparison mode to `cli-smoke.ts` that runs each selected case
     against both launch targets (CLI `--json`, text, and MCP via
     `scripts/mcp-call.ts`) and diffs the outputs. It reuses the case list and
     the existing CLI/MCP parity code rather than adding a new harness.
   - Live data can change between two calls, which is why today's CLI/MCP
     comparator checks shape only. Comparison cases therefore use pinned
     inputs (exact package versions, fixed refs) and run back to back, with
     width and color pinned. A short explicit list of refreshing values (for
     example download counts and refresh times) is compared for presence and
     type only. Everything else, including source dates, must be equal.
     Fixed-data equality across implementations is not available, because the
     two implementations read different upstream APIs.
10. **Measure and record on the PR.**
    - Commands: `pkg info npm:express`, `pkg info npm:express@4.21.2` and
      `pkg info cargo:serde`, each compact and `--json`.
    - 20 warm runs per command per CLI with `hyperfine` against production,
      using the release-built Rust binary and the built TypeScript CLI under
      Node. Report end-to-end p50/p95.
    - Request duration, response bytes and request count per command, from
      both CLIs' `GITHITS_DEBUG` lines.
    - Rust binary size.
    - The comparison result, with every difference traced to a gap-table entry.

**Edge cases.**

- Version not found vs package not found; unknown registry; scoped npm names.
- Missing optional data (no GitHub data, no security data).
- 401 from the API; no stored credentials; expired stored token.
- An invalid `GITHITS_ENV` must not break `--help` or `--version` (repository
  rule: no eager network config validation).

**Tests.**

- `githits-api`: request path, query and group selection per mode, and
  problem-to-error mapping, using recorded development-API bodies (a handful
  of fixtures, each under ~10 KB).
- `githits-tools`: definitions, validation, and formatter output for full,
  partial and minimal packages, with a mock client.
- Binary: credential lookup order with a fake store; `pkg info` and
  `mcp start` wire tests (raw JSON-RPC over an in-memory pipe).
- Embedding test (step 7).
- TypeScript: the success diagnostics line is emitted and contains no
  credentials.
- Live: the comparison and smoke subset prove behaviour beyond unit tests.

**Docs.**

- New `docs/implementation/rust-workspace.md`: crate ownership, the embedding
  contract, commands, credential lookup.
- `AGENTS.md`: Rust command lines.
- The success diagnostics line, documented where `docs/implementation/config.md`
  describes `GITHITS_DEBUG`.
- A `changes/` fragment for the TypeScript-visible changes.

**Acceptance.**

- The release-built Rust `pkg info` and `pkg info --json` succeed against
  production with an existing TypeScript CLI login, and against development
  with `GITHITS_ENV=dev`.
- The side-by-side comparison of the pinned cases (text, `--json`, MCP) shows
  no differences except gap-table fields and the listed refreshing values.
- The filtered `pkg info` and `pkg_info` smoke cases pass against the Rust
  binary, unauthenticated and authenticated, except assertions on gap-table
  fields.
- The full TypeScript smoke suites still pass with default options.
- The embedding test passes.
- The `Rust` CI job passes and runs on every PR.
- The PR records the efficiency table, the field contract table, the binary
  size, and implementation line counts (Rust vs the TypeScript it replaces).
- Each gap is filed as a public API addition or v2 item.
- Implementation stays within ~2k changed lines per PR. Estimate the
  components before starting. If the total exceeds the budget, split into:
  1a, workspace, CI, `githits-api`, `githits-tools` and the embedding test
  (proves the library); 1b, the binary (CLI, MCP, credential lookup),
  TypeScript diagnostics, smoke subset, comparison and measurements. If 1a
  alone exceeds the budget, port the formatter's verbose sections in 1b. The
  phase outcome is met after the workspace, single-target binary, and a follow-up that ports the TypeScript multi-target CLI and MCP descriptor have merged.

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

**Known gap before coding.** Calls with `wait_timeout_ms` between 210001 and
300000 are valid today but rejected by the public API. Do not clamp silently.
File it as a public API addition and record it in the field contract table.
Parity is claimed only once the public API accepts the range, or the user
accepts a lower advertised maximum.

**Steps.**

1. **Field contract table** for grep, as in phase 1. Include package targets
   that expand into repository and documentation-site evidence.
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
   - Run the grep cases side by side and through the smoke subset.
   - Grep smoke assertions that replay hits through `read` are separated from
     the grep subset and run once `read` is ported.
5. **Measure** with phase 1's method, on already-prepared targets: one
   package-scoped and one repository-scoped pattern, each compact and
   `--json`. One cold target is timed as evidence only, since preparation may
   finish within the wait.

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
