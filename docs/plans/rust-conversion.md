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
| Existing TypeScript OAuth logins work through the public API in production and development. | Authenticated comparisons in [#599](https://github.com/githits-com/githits-cli/pull/599) and [#600](https://github.com/githits-com/githits-cli/pull/600) |
| Native Research targets the approved public stream and authored display contracts. The deployed public route remains blocking until rollout. | [Native Research](../implementation/research.md#native-cli-and-mcp) |
| The [public API parity work](#public-api-parity) owns the remaining `pkg info` gaps and the approved batch operation. | Field contract and comparisons in [#597](https://github.com/githits-com/githits-cli/pull/597) and [#600](https://github.com/githits-com/githits-cli/pull/600) |
| TypeScript and Rust grep enforce the same 210000 ms wait cap, and TypeScript list uses that cap. | [TypeScript wait cap](https://github.com/githits-com/githits-cli/pull/601) and [Rust grep adapter](https://github.com/githits-com/githits-cli/pull/603) |
| `npx githits@latest` is the documented run path in `init`, skills and the MCP registry entry | `src/commands/init/init.ts` (`AGENT_SAFE_CLI`), `server.json` `runtimeHint: "npx"` |
| The `ci / Rust` job runs on every PR and is required on `main`. | `.github/workflows/ci.yml` and the `main` branch rules |
| Smoke suites compare the compiled TypeScript CLI and native Rust `pkg_info`, `grep`, `read` and `list` across CLI and MCP. | [Rust workspace checks](../implementation/rust-workspace.md#local-checks) |
| TypeScript stdio uses SDK v2 for both the legacy handshake and `2026-07-28` discovery. It serves the canonical GitHits skill on the modern path. | [Protocol negotiation and server-delivered skill](../implementation/tools.md#protocol-negotiation), [MCP package entry points](../../packages/mcp/README.md#mcp-typescript-sdk-v2) |
| Native stdio on `rmcp` 3.12.1 serves the existing tools through both lifecycles, echoes `2024-10-07` during legacy initialization, and serves the canonical GitHits skill on the modern path. | [Native and TypeScript stdio protocol probe](https://github.com/githits-com/githits-cli/pull/641) |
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
2. **Research progress.** Rust uses the opt-in public Research event stream with
   the blocking public route for explicit stream unavailability. Both routes
   use the authored display representation. See [Native Research](../implementation/research.md#native-cli-and-mcp).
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
| Rust reads and writes the keychain entries the TypeScript CLI wrote | Release tests exercise isolated Windows Credential Manager and Linux Secret Service. macOS read existing logins during the spike. | [Native auth storage](../implementation/rust-workspace.md#native-auth-storage) | Distribution prerequisites (phase 6) |
| The public API path is efficient enough for each tool | Package info and grep measured. Other tools remain unverified. | [Package-info timing](https://github.com/githits-com/githits-cli/pull/599), [batch timing](https://github.com/githits-com/githits-cli/pull/600) and the [spike report](https://github.com/githits-com/githits-cli/pull/603#issuecomment-7523496116). Measure each tool as it is ported. | Each tool port |
| The public API data covers every field each TypeScript tool shows | Known [public API gaps](#public-api-parity) for `pkg info`, `grep`, `read`, `list` and `search`. Other tools remain unverified. | Field contract table per tool | Each tool port |
| Porting rate and total effort | The spike measured the rate for package info and grep. The later tool mix still determines total effort. | [Spike report](https://github.com/githits-com/githits-cli/pull/603#issuecomment-7523496116) and each tool port | Each tool port |
| An external host can embed `githits-tools` without depending on the binary | Verified by the spike part 1 embedding test. | `crates/githits-tools/tests/embedding.rs` | Spike part 1 |
| The pinned Rust MCP SDK can match TypeScript's oldest legacy negotiation | Verified. The supported-revisions override echoes `2024-10-07`. | [TypeScript and Rust legacy and modern wire comparison](https://github.com/githits-com/githits-cli/pull/641) | Host features (phase 5) |
| The native binary and npm package must report one version from a single source | Root `package.json` already owns the npm release version and generated plugin versions. The native CLI currently repeats it in `crates/githits/Cargo.toml`. | Derive the native Cargo and platform-package versions from the root version and check the packed artifact. | [Cutover](#cutover-phase-7-distribution) |
| Linux distribution without a preinstalled D-Bus library | The native host uses the Rust Secret Service client. The release fixture checks startup and API access in a stock image without libdbus. | [Native auth storage](../implementation/rust-workspace.md#native-auth-storage) | Distribution prerequisites (phase 6) |

## Cross-cutting considerations

- **Security.** Tokens are never logged or shown in errors, and Rust credential
  types redact in `Debug`. Credential storage keeps today's locations and MCP-URL
  namespaces, so existing logins carry over without migration. The libraries
  never read credentials themselves; hosts supply them.
- **Performance.** Each ported tool records end-to-end latency, request
  duration and response bytes against the TypeScript baseline using the
  [spike measurement method](https://github.com/githits-com/githits-cli/pull/603#issuecomment-7523496116). Public API data-group selection replaces the TypeScript `@include`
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
- **Release fragments.** The Rust crates ship nothing before cutover. Notable
  Rust-only changes use `none` impacts for both public TypeScript artifacts,
  per `changes/README.md`. Changes to published TypeScript surfaces record
  their actual release impacts.

## Phase map

| # | Phase | Outcome | Depends on |
| --- | --- | --- | --- |
| 1 | Spike part 1: workspace, library boundary, `pkg info` | `pkg info` works through the public API from the Rust CLI, its MCP server and an embedding test host; efficiency measured; Rust CI live | none |
| 2 | Spike part 2: `grep` and go/no-go | Rust `grep` with preparation works; measured porting rate, efficiency and public API gap list; go/no-go | 1 |
| 3 | Shared tool definitions | Tool names, descriptions, input schemas, annotations, and the stable guide have one authored source. Comparison covers the descriptors and output of every ported tool. | 2 (go) |
| 4 | Tool port | All tools ported in vertical slices, each matching TypeScript output; public API gaps closed; research progress decided | 3; public API additions |
| 5 | Host features | Login, refresh, logout, status, settings, doctor, [npm update policy](../implementation/update-check.md#native-cli), init and setup work in Rust. Stdio matches TypeScript protocol negotiation, bundled Skills delivery, deadlines and attribution. | 3 |
| 6 | Distribution prerequisites | The native release reads and writes existing credentials, preserves terminal session grouping, adopts system TLS trust, and runs in isolated agent evals | Stable native auth and attribution to start. |
| 7 | Cutover | Rehearse native npm distribution, then switch the published CLI to Rust after a short TypeScript freeze. Remove the TypeScript CLI after the switch. | 4, 5, 6 and generally available public API |
| 8 | Library consumers | `@githits/mcp` consumers can move to the Rust libraries. The authored tool contract moves before any `@githits/mcp` deprecation. | 7 |

Rust `pkg info` moves to the approved batch operation and selected evidence when
the public API deploys them. Both are Phase 4 dependencies for closing its gaps.

Cutover requires output that backs every Rust tool descriptor claim. Close the public API gaps or revise the shared descriptors before shipping.

During Phase 7, decide where tool definitions will be authored once the TypeScript factories are removed.

### Public API parity

The public API parity plan owns the open gaps. Approved package-info additions
expose license provenance, skipped-release reasons, registry repository, advisory
history, recent changes and security coverage gaps behind selectors. The approved
`POST /v1/packages/batch` operation returns per-facet partial results. The
approved grep additions expose target resolutions, path warnings and indexing
estimates behind selectors. These fields remain gaps until deployment. A grep
missing-ref problem still lacks the typed recovery evidence documented in the
[client field contract](https://github.com/githits-com/githits-cli/pull/602).
The public `version_recovery` selector adds the registry latest field used by
TypeScript's `latestVersion` detail and missing-version recovery message.
Production deployment is pending. Select it in Rust after deployment and
include a mixed-result batch with an unavailable version in the comparison.
The [read field contract](https://github.com/githits-com/githits-cli/pull/608)
covers documentation and symbol selectors, continuation and recovery.
The [list field contract](https://github.com/githits-com/githits-cli/pull/611)
tracks guidance, aggregate estimates, source provenance and structured preparation
and error recovery details.
The [search field contract](https://github.com/githits-com/githits-cli/pull/613#public-api-field-contract)
tracks hit evidence, exact follow-up actions, progress and typed ref recovery.
The [code diff field contract](https://github.com/githits-com/githits-cli/pull/621)
tracks per-side release correspondence, partial error identity and public
admission of Pub, Launchpad and Googlesource targets.
Public read, search and search status accept the same 210000 ms wait limit as
the TypeScript and Rust commands.

Each tool's field contract table feeds the public API work, so gaps can close
while later tools are ported. Phases 4 and 5 can run as parallel lanes.
Phases 4–8 get tactical detail at reorientation.

#### Native read, list and search evidence

The [native discovery contract](../implementation/rust-workspace.md#read)
covers explicit read selectors, typed ref recovery, inventory guidance,
timing, resolution details, hit evidence and search progress. The wire
catalogues are shared across native hosts. Compare the same retained search
reference, include partial results and keep paired comparisons strict for
these fields. Recheck the following gaps when the public API changes.

- Read still lacks symbol suggestions and explanatory messages, release
  correspondence, continuation actions and structured indexing ref and
  timing on preparation failures.
- Inventory preparation errors can provide an indexing ref but lack structured
  duration, package, versions and hint. Avoid parsing these facts out of prose.
- Recheck missing-version alternatives across discovery operations. A search
  may still serve hosted documentation when code resolution fails.

## Phase 1: Spike part 1, workspace, library boundary and `pkg info`

The workspace and Rust CI are live. The embeddable `pkg_info` tool uses the
public API with the existing TypeScript login in both environments. The release
binary and stdio MCP support single-target and ordered batch lookups. Comparison
and performance evidence is recorded in [the workspace PR](https://github.com/githits-com/githits-cli/pull/597),
[the binary PR](https://github.com/githits-com/githits-cli/pull/599) and
[the batch PR](https://github.com/githits-com/githits-cli/pull/600). See
[Rust workspace](../implementation/rust-workspace.md) for the embedding contract,
credential lookup and checks.

## Phase 2: Spike part 2, grep and go/no-go

Rust grep works through the public API from the CLI, stdio MCP and the
embedding library. It handles bounded first-page preparation, wait expiry,
recovery guidance and continuations. See the [workspace guide](../implementation/rust-workspace.md),
[adapter PR](https://github.com/githits-com/githits-cli/pull/603) and
[spike report](https://github.com/githits-com/githits-cli/pull/603#issuecomment-7523496116)
for comparison, measurement and public API gaps.

The user decided **GO** on 2026-12-09:

> This is not even about performance, this is about capabilities we get by being able to integrate our tool/CLI ecosystem.

## Phase 3: Shared tool definitions

The stable MCP tool names, descriptions, input schemas, annotations, and guide
have one authored TypeScript source. The existing asset command regenerates the
crate-local Rust projection. Native stdio advertises the implemented tools with
the same descriptors and serves the same static guide. See the
[shared MCP contract](../implementation/rust-workspace.md#shared-mcp-contract)
and [delivery PR](https://github.com/githits-com/githits-cli/pull/606).

## Phase 4: Tool port

Rust `read` follows the exact package, repository, and hosted-documentation
locators returned by grep. The CLI and MCP share the tool implementation and
descriptor, and native smoke replays both kinds of grep read action. See the
[client and field contract](https://github.com/githits-com/githits-cli/pull/608),
[native tool and comparison](https://github.com/githits-com/githits-cli/pull/609),
[validation follow-up](https://github.com/githits-com/githits-cli/pull/610),
and [commit dates, symbol candidates, and recovery](https://github.com/githits-com/githits-cli/pull/628).

Rust `list` inventories paths and hosted pages with filters, pagination and
preparation guidance. The native CLI and MCP preserve the exact file and page
actions that lead to `read`. See the [client and public API field contract](https://github.com/githits-com/githits-cli/pull/611)
and the [native tool and comparison](https://github.com/githits-com/githits-cli/pull/612).

Rust `search` and `search_status` support multi-target discovery, per-source
status, pagination and retained search sessions from the CLI and MCP. See the
[public client and field contract](https://github.com/githits-com/githits-cli/pull/613),
[shared request and response logic](https://github.com/githits-com/githits-cli/pull/614),
[shared formatter](https://github.com/githits-com/githits-cli/pull/616) and
[native hosts, comparison and measurements](https://github.com/githits-com/githits-cli/pull/617).

Rust `pkg deps` uses the public direct, group, graph and issue selectors and
the shared dependency descriptor. The CLI and MCP show the same inventory and
use typed version alternatives for recovery. See the [public dependency client
and field contract](https://github.com/githits-com/githits-cli/pull/618),
[shared tool logic](https://github.com/githits-com/githits-cli/pull/619), and
[native hosts, comparison and measurement](https://github.com/githits-com/githits-cli/pull/620).

Rust `code diff` compares package and repository ranges with name, stat and
patch views and typed side-aware recovery. See the [public client and field
contract](https://github.com/githits-com/githits-cli/pull/621), [shared tool
logic](https://github.com/githits-com/githits-cli/pull/622), and [native CLI and
MCP](https://github.com/githits-com/githits-cli/pull/623).

Rust `pkg vulns` reports ordinary advisories and independently counted unrated
bundled groups, separates Related findings of unproved applicability, and
offers resolved dependency counts and findings on request. The native CLI
and MCP share the formatter and replay typed
version alternatives. Development parity records the remaining gaps in
registry coverage, assessment and publication provenance, per-artifact
evidence, full source reports, and dependency metadata beyond the
[public finding fields](../implementation/rust-workspace.md#embedding).
See the [public client and field contract](https://github.com/githits-com/githits-cli/pull/624),
the [native hosts](https://github.com/githits-com/githits-cli/pull/625),
and the [compact text follow-up](https://github.com/githits-com/githits-cli/pull/626).
The bundled projection is available in both public API environments.
See the [production comparison](https://github.com/githits-com/githits-cli/pull/625#issuecomment-7560064807).

Rust `pkg changelog` shows latest and range timelines, exact release notes,
and verified statement evidence through the CLI and MCP. Both hosts offer
typed version recovery. See the [public client and field contract](https://github.com/githits-com/githits-cli/pull/627),
[native hosts and comparisons](https://github.com/githits-com/githits-cli/pull/629)
and the [exact release evidence contract](../implementation/rust-workspace.md#embedding).
Exact statement selection, statement commits, generation state and standalone
Pub timelines remain public API gaps. When the public API adds a body hash or
exact statement mode under C1, use it in place of comparing the two release
bodies.

Rust `pkg upgrade-review` and `pkg_upgrade_review` use one public aggregate
request for single and batch reviews. The CLI and MCP share the available
security, compatibility and dependency evidence and preserve per-review
unknowns. See the [public client and field contract](https://github.com/githits-com/githits-cli/pull/632)
and [native hosts and comparisons](https://github.com/githits-com/githits-cli/pull/633).
[Compact native batches](../implementation/pkg-upgrade-review.md#other-evidence-and-fact-reporting-rules)
request original publication links for target advisories and display links for
up to two confirmed findings per target. Detailed text and JSON need
publication records on introduced, fixed and unchanged direct advisories and
on transitive package rows in the public aggregate. JSON also needs them on
current-version advisories. Latest version, advisory assessment, statement
evidence, ranking, migration guides and Pub admission remain public API gaps.
Standalone changelog statements differ from upgrade review's range analysis.

Rust `resolve` and `resolve_target` rank packages, repositories and documentation
sites through the public target resolution route. Both hosts keep rank and
ambiguity evidence, avoid unsafe continuations, and share the TypeScript
descriptor. See the [public client and field contract](https://github.com/githits-com/githits-cli/pull/635)
and [native hosts](https://github.com/githits-com/githits-cli/pull/636).
Distinct producer replay locators and Pub filter admission remain public API
gaps.

Rust `example` and `get_example` generate and save examples through the public
example route. The CLI, MCP and embedding library preserve Markdown, reference
attribution and saved identity. The public API still lacks native read
locators, the explanation flag, language suggestions and live progress. An
explicit `--explain` is rejected before generation. See the
[generated examples contract](../implementation/rust-workspace.md#generated-examples).

Rust `research` uses the public event stream and authored display through the
CLI and stdio MCP. Both preserve thread continuation and typed recovery. The
blocking display route handles explicit stream unavailability. Loopback fakes
cover these paths. Live development verification of generation and streamed
progress requires explicit approval for a paid Research request.
See [Native Research](../implementation/research.md#native-cli-and-mcp).

## Phase 5: Host features

### Credential storage, status, logout and refresh

The Rust binary reads the existing TypeScript credential records, uses the
shared auth lock, and supports status, logout and rotation of stored OAuth
tokens. The public API client receives credentials from the host. See the
[Rust authentication contract](../implementation/auth.md#rust-host-compatibility)
and [#642](https://github.com/githits-com/githits-cli/pull/642),
[#647](https://github.com/githits-com/githits-cli/pull/647) and
[#646](https://github.com/githits-com/githits-cli/pull/646).

The public API accepts personal tokens ([confirmed by the product owner on 2026-12-14](https://github.com/githits-com/githits-cli/pull/709#issuecomment-7705261455)).
Native [`githits auth token`](../implementation/auth.md#rust-host-compatibility)
supports command substitution. Align TypeScript `auth token` with native
refresh diagnostics. An OAuth outage currently sends TypeScript users to
login even though the session is retained. Verify both CLIs return status 1,
empty stdout and the underlying refresh error with appropriate retry guidance
for transient failures. Keep sign-in guidance for missing or rejected credentials.

### Browser login

Native `githits login` uses the accounts consent flow and shares the existing
OAuth session with TypeScript. Both CLI hosts embed the same
[callback pages from #653](https://github.com/githits-com/githits-cli/pull/653).
Callback and transient exchange failures preserve the current session. The
CLI clears a rejected reusable client only when its saved token and client
records still match, as described in [#651](https://github.com/githits-com/githits-cli/pull/651).
Both hosts keep the existing credential format. If the OAuth exchange succeeds
and saving fails, users can complete sign-in with `githits login --force` once
storage is writable. If the failed write leaves a mismatched client and token,
the next rejected refresh follows the normal sign-in recovery.
See the [OAuth flow](../implementation/auth.md#oauth-pkce-flow) for the shared contract.

### Interactive automatic sign-in

The native CLI reuses standalone browser login for eligible interactive
commands, including Settings after local validation and confirmation.
See [Interactive automatic sign-in](../implementation/auth.md#interactive-automatic-sign-in)
for the shared terminal, metadata, continuation, and error behavior. Init
reuses the flow when the setup slice lands.

### Settings and doctor

Native Settings uses the self-scoped Accounts API with the setting names and
validation from `src/commands/settings-schema.ts`. The auth host owns TOML and
environment precedence for credentials. Settings writes affect the account and
the existing OAuth refresh may persist rotated credentials. The command keeps
the [TypeScript text, JSON and confirmation contract](../implementation/cli-commands.md#githits-settings).
Native Doctor exposes schema-version-1 JSON and text using the
[redacted diagnostics contract](../implementation/cli-commands.md#githits-doctor).
The host owns runtime and service reporting. Auth owns config precedence and
the read-only snapshot of existing canonical and legacy files.

### Update check

The Rust CLI uses the shared XDG npm cache, invocation policy, and bounded
notice flush. A cached deprecation blocks the next eligible command. A failed
refresh preserves the previous cache record and notice.
See the [update check contract](../implementation/update-check.md#native-cli)
and [#645](https://github.com/githits-com/githits-cli/pull/645).
Distribution version-source changes belong to the cutover rehearsal.

### Init and setup

Treat [#505](https://github.com/githits-com/githits-cli/pull/505)
(`464f0cf8`) as the merged baseline. Recheck main before each increment.
[Setup behavior](../implementation/init-guidance-and-expanded-agent-support.md)
and [reporting](../implementation/init-setup-output.md) describe the contract.
The interactive default is hosted MCP. Fresh terminal `--yes` and staged
runs without a selector prefer local MCP where supported and preserve an
existing canonical transport. Explicit selectors and interactive choices
request migration. Never switch transports on failure. Cursor stays hosted,
including the distinct preserve-mode guidance policy. Claude Desktop gets a
directory handoff only, retaining legacy config for explicit removal.

#### Delivery order

Keep each PR below about 1,500–2,000 implementation lines. The baseline has
11,522 non-test lines under `src/commands/init/` and 19 hosts. Keep all
execution in the native binary. The host crate owns setup because it controls
terminal interaction, filesystem paths, subprocesses and login. Keep these
out of the transport-neutral tool library.

1. **Bare MCP entry point and comparison fixtures.** [#679](https://github.com/githits-com/githits-cli/pull/679)
   added the [terminal and stdio comparisons](../implementation/rust-workspace.md#local-checks).
   Keep both hosts aligned on Cursor's hosted setup and VS Code's `servers`
   example. Run the comparisons for each subsequent setup change.
2. **Shared host data and availability.** Use plugin generation
   checks for canonical guidance assets. Following [#672](https://github.com/githits-com/githits-cli/pull/672),
   move names, path templates, routes and availability rules from the
   TypeScript factories into one host data file under `crates/githits/data`
   consumed directly by both languages. No generated Rust copy. Reuse the
   installed-skill root map and canonical payloads. Exercise both profiles, scopes, OS path semantics
   and native command variants against the factories. Functions are not
   serializable. Keep runtime probes and path resolution in host code, with
   explicit parity cases for overrides, binary lookup, timeouts and Pi/Q
   command resolution. Never capture the build machine's home or environment.
3. **Read-only setup status.** Share config classification between file and
   command probes, including local command equivalence, canonical HTTP,
   disabled, malformed, unreadable and unsupported states. Resolve preserve
   mode per host. Check skills, references, instructions and historical
   targets. Expose `--detect-agents` text and JSON with matching IDs, manual
   actions, auth guidance, follow-up commands, option errors and exit codes.
   Verify plain non-TTY init and rejection of unattended `--yes`.
4. **Config changes and recovery.** Exercise setup and removal against
   JSON/JSONC, Codex TOML and Hermes YAML individually. Preserve unrelated
   data and match formatting, comments, symlinks and atomic replacement
   behavior for each format. Reuse classification for preflight and recheck.
   Before native writes, land two separate TypeScript fixes from main,
   each with a change fragment and commented round-trip regression tests.
   JSONC currently loses comments through whole-object serialization and
   Hermes YAML reflows unrelated text through document rendering. Use the
   existing JSONC edit and YAML source-range APIs to patch only the target.
   Document the insertion rules in `docs/implementation/` with each fix.
   Derive indentation and line endings from the file, align with siblings,
   and specify comma placement and what remains after the last removal.
   Verify untouched bytes and exact inserted text for add, replacement and
   removal, including compact, multiline, CRLF and commented fixtures. These fixes
   do not block bare MCP, the comparison harness or shared host data.
   Before implementing native edits, prove localized preservation with Rust
   libraries for each format, including TOML, against the same whole-file
   expectations. If coverage is missing, report
   the evidence and propose a minimal editor before proceeding. Never fall
   back to whole-file serialization. Render from scratch only for missing
   or empty files.
5. **Command and composite changes.** Match ordered Claude/Gemini legacy
   cleanup, scoped replacement, Pi adapter, Q and Codex native command
   behavior. Verify state after mutations, including shared Claude/Pi
   project files, failed steps and reruns. Hosted Codex edits TOML directly.
6. **Guidance lifecycle.** Install and verify the requested skill files and
   managed blocks, union shared targets by path, and clean historical
   Cline/Junie files only after successful verification. Reuse native marker
   and checksum code with explicit enrollment semantics distinct from
   startup refresh. Test removal and preservation of unrelated content.
7. **Staged installation.** Wire `--install-agents` text and JSON to the
   same scan and executors. Match ID validation, selected-only changes,
   partial results, no-ops, guidance repair, `--skip-login` and recovery.
   Reuse native login only for eligible local work. No CLI login dependency
   for hosted, manual or guidance-only selections.
8. **Terminal setup.** Share staged decisions with terminal `--yes` and
   interactive profile, scope, agent, guidance and review prompts. Cover
   cancellation, empty selection, direct CLI skills without MCP probes,
   explicit guidance flags, login callback options and readiness reporting.
   Compare hosted status, per-command consent, sequential sign-in and
   rechecks using stubs only. Split hosted sign-in interaction into its own
   review if needed.
9. **Uninstall.** Wire both `uninstall` and `init uninstall` to the same
   removal path. Match selection, `--keep-guidance`, project and bulk cleanup,
   shared-root protection, failed removals and CLI-only installs. Exercise
   `init --yes uninstall`, inherited `--project` and unknown init actions.

Simplify orchestration by resolving each selected host once into typed
actions shared by review, execution, verification and reporting. Keep
availability independent for direct CLI skills. Derive human and staged
results from the same outcomes instead of porting separate branches of
`init.ts`. Preserve the timing of consent, precondition checks and rechecks.

#### Acceptance and assumptions

Build the TypeScript oracle from the same main revision used as the native
PR base. Record that SHA and the Node version with the results. Run process
comparisons on macOS locally and Linux in CI. Use the existing Windows
runner for redirected runs, native paths, executable lookup and atomic file
replacement. Use Unix pseudo-terminals for mixed streams and prompt tests.
Compare the built CLI and release binary with independent, identical temporary
homes and project trees, allowlisted environment, isolated config overrides
and stub-only agent PATH. Use a pseudo-terminal for prompts, redirected
streams for staged runs, fake login dependencies for auth branches and no
live sign-in or credential access. Check stdout, stderr, status, parsed JSON,
ordered stub calls, and before/after trees including bytes and link targets.
Normalize temporary paths and terminal control noise. For parse failures,
exclude only runtime parser wording. Compare authored text, codes, paths,
locations where available and unchanged file bytes. Check narrow
no-color prose and copyable commands. Cover every host and supported scope
in both profiles plus unsupported scopes, default/preserve, explicit migration,
repeat runs, broken files, partial failures and repair. Exercise executors
directly until their command is wired, then replay through the binary.
Every PR lists the cases it turns green and reruns the previously passing
cases. Start process comparisons in the first PR. For internal layers, run
the same fixtures against the TypeScript and Rust operations before public
command wiring, then retain end-to-end coverage as commands become available.
Record inherited TypeScript defects separately for paired corrections.
No setup parity claim until the complete matrix passes or differences are
identified as inherited defects.

### Native MCP host parity

The protocol and Skills increment uses the pinned `rmcp` lifecycle for the
same legacy handshake revisions and `2026-07-28` discovery as TypeScript. Both
modes use the same native catalog and quick-start guide. The modern mode
serves the canonical skill from the embedded contract. See the
[native host and shared contract](../implementation/rust-workspace.md#native-host-adapters).

The request attribution and cancellation increment uses `rmcp` request
context for client identity and cancellation and `reqwest` for the deadline
through body consumption. The binary resolves local session headers. The
[native request contract](../implementation/rust-workspace.md#embedding)
and [wire verification](https://github.com/githits-com/githits-cli/pull/643#issuecomment-7569286940)
cover attribution, cancellation and the delayed-body deadline.

Native local MCP startup refreshes recognized installed guidance and honors
the shared update policy. See the [installed MCP skill lifecycle](../implementation/init-guidance-and-expanded-agent-support.md#installed-mcp-skill-lifecycle).

### Error classification and paid request recovery

Pair two separately reviewed PRs against main, one per language. The verified
baseline is ce2e36d. Assume a transport failure cannot prove whether a paid run
finished. Retry requires proof of a connection failure, pre-admission
rejection or rollback. Preserve cancellation and existing server rejection
semantics. No new automatic retries.

1. TypeScript CLI and MCP
   - Core owns HTTP and transport classification because the host
     cannot infer delivery from a message. Make sanitized proxy failures retain
     TypeError and only allowlisted connection codes, never raw proxy causes.
     For get_example,
     even refused connections follow native example recovery. Transport
     errors and 5xx use NETWORK and BACKEND_ERROR with the existing 504
     possibly-saved action and retryable false. Keep TIMEOUT for deadlines and 504.
     Preserve 400 and 403 detail as INVALID_ARGUMENT and ACCESS_DENIED after
     terms handling. Share CLI and MCP mapping.
   - Raise Research deadlines from 210 seconds (TypeScript) and 215
     seconds (Rust) to 250 seconds, below the 270-second idle limit.
     For a Research TIMEOUT problem in HTTP or an SSE error event, honor
     retryable only when explicitly true. False or absent means the run
     may have completed. Native needs the public API's 240-second deadline
     and explicit rollback signal. TypeScript calls /ask directly and needs
     that endpoint to return a typed TIMEOUT with retryable true on rollback.
     Both clients can ship first because untyped timeouts remain uncertain.
     Never infer rollback from status or prose alone. Keep native 503 retryable.
     Direct /ask also returns 503 after execution starts. Permit retry only
     for its explicit admission refusal with no run identifiers.
   - Only proven connection failures are retryable NETWORK errors. Lost
     responses, local deadlines, 502 and other untyped 5xx except native 503
     (including untyped 504) warn the run may have completed and set
     retryable false. Preserve known run identifiers. Use TIMEOUT for 504
     and local deadlines, BACKEND_ERROR for other gateway failures.
     Read bounded error bodies to distinguish typed from untyped timeouts.
   - Consume OAuth bodies inside fetchWithTimeout, isolate JSON
     parsing, classify transport failures separately and map refresh 429 to
     retryable RATE_LIMITED with parsed Retry-After. Verify login, token
     refresh and tool propagation without exposing response bodies.
     Apply the paid Research deadline to the request, excluding credential
     acquisition and refresh. Preserve cancellation. Map OAuth and keychain
     timeouts and refresh throttling separately in Research and example.
   - Distinguish pre-submission OAuth timeouts at the OAuth boundary
     before mapping a bare public FetchTimeoutError from get_example as
     possibly saved. Without an app URL ask users to check Agent sessions
     in the GitHits app and allow 5-10 minutes. Do not guess the deployment.
     Keep other operations retryable. Expose the existing
     GitHitsRequestTimeoutError through @githits/mcp/tools for injected
     services specifying an app URL, with a browser-safe constructor signature.
     Remove retry advice from the exported error message.
     Document both cases and test through the public callable and packed entry
     in tools.md and package tests. An opt-in constructor alone leaves existing
     callers with unsafe retry guidance.
   - The CLI-only Settings service owns Accounts network and backend
     errors. Map them and FetchTimeoutError in the CLI handler as retryable
     NETWORK, BACKEND_ERROR (5xx) and TIMEOUT. Consume response bodies
     inside the deadline and separate JSON parsing from transport errors.
     Treat missing confirmation and invalid service configuration as user
     input errors without a bug footer. Map Accounts validation and access
     denials to INVALID_ARGUMENT and ACCESS_DENIED with no retry or footer.
     The separate validation change owns Accounts URL checks before sign-in.
2. Native CLI and MCP
   - In the API client distinguish connect, timeout and interrupted
     Research sends. Match TypeScript interruption and deadline policy in the
     tool mapper, covering typed and untyped HTTP errors and in-band
     stream failures. Separate gateway 504 from local deadline metadata.
     Include details.apiCode for validation and invalid session
     errors while leaving thread conflict unchanged.
   - Share the 401 authentication and 403 terms status/code predicate
     across ordinary and Research requests. Reuse the single OAuth refresh
     budget. No refresh for environment credentials or unrelated denials.
   - Match Settings and OAuth classifications above using
     native Failure and existing delay parsing. Carry refresh throttling
     and delay through the authentication callback to the tool instead of
     dropping it as missing credentials. Test both initial and forced refresh.

For each finding first reproduce on main with focused failing tests. Exercise
HTTP and SSE TIMEOUT with true, false and absent retryability, lost responses
after send, proxy refusal and reset, OAuth body stalls versus
malformed JSON, 429 delay, terms replay limits, Accounts body stalls, resets
and 5xx, and local refusals. Check text, JSON and MCP envelopes where applicable.
Update tools,
Research, auth and CLI command contracts and release fragments with each PR.
Run focused Bun or Rust tests, build, CLI and MCP smoke (native release binary
for Rust), and targeted agent evaluation for changed tool behavior. Record
review receipts and CI on the PRs. Hosted changes require a package release
and host update.

### Local validation, startup and diagnostics before cutover

Assume a signed-out terminal can offer browser login. A local MCP client
must be able to discover tools without credentials or working network configuration.
Preserve existing command eligibility, credential namespaces, machine output
and valid request shapes. Check each eligible command and alias against its
host's registration, including local-only code paths. Keep these delivery units
independently reviewable.

Settings already defers sign-in through local confirmation and Accounts
configuration validation in both hosts. Keep that boundary and inherited
JSON behavior. The remaining increments are grouped by contract.

1. **Both CLIs, paid input.** Reject empty or whitespace-only example
   queries, explicit languages and Research targets before login. Preserve
   existing question checks, omitted targets, inferred languages and valid
   strings. Check parsed Example arguments before login without quoting
   whitespace in errors. Use Research's positional resolution to distinguish
   a target from a question.
   Verify zero requests in signed-out terminals and INVALID_ARGUMENT in
   piped JSON, plus successful continuation for valid input.
2. **Both CLIs, request preparation.** Check remaining eligible commands
   and aliases against registration, including lazy TypeScript groups.
   Reuse command-owned pure argument preparation before the root login
   hook or inside deferred actions. In Rust, prepare before invoking login
   as Example, Research, search, resolve, code diff and `pkg vulns` already
   do. Cover code diff ranges, grep limits, read ranges, mixed package forms,
   dependency and upgrade options. In native automatic login preparation
   (`auth/auto_login.rs::prepare`), validate the required environment before
   session resolution for every eligible command, including Example, Research,
   search, resolve, code diff and `pkg vulns`. Argument checks alone do not
   validate service configuration. Prove no login or token refresh on local
   errors, including with an invalid selector or public API URL. Keep
   local-only paths available.
   Correct the localhost OAuth base example without changing discovery.
3. **TypeScript local MCP startup.** Defer network composition through first
   use, including proxy, URL selection, runtime defaults and progress relay.
   Preserve the TypeScript root sign-in hook's URL and proxy checks before
   browser login. Test malformed overrides and proxy settings in a signed-out
   CLI terminal and assert zero OAuth requests. Test handshake, catalog and local
   guidance under malformed environment values, then the first affected
   network operation.
4. **TypeScript terminal and authentication errors.** Treat EOF as a decline
   in the shared confirmation prompt and test Terms and an init confirmation
   under Node. Fix root mapped error wrapping at stderr width and debug stack
   output while keeping JSON parseable. Record rejected status/token refresh
   clears through the existing session diagnostics store for doctor.
5. **Both hosts, doctor.** In keychain mode, base recovery advice on session
   and clear timestamps even with a stale file. Preserve file-mode and newer
   session suppression. Wrap recommendations with hanging indentation on
   stdout. Check narrow and ordinary widths and unchanged JSON.
   In native diagnostics, distinguish invalid URL components from insecure
   transport across service, OAuth and doctor diagnostics. Resolve a bare
   executable name from the running binary, preserving explicit paths.
   Test a conflicting local entry and malformed HTTPS overrides.
6. **Both hosts, Research terminal output.** Fit progress to one stderr row
   including the mark and Unicode display widths. Wrap native error prose
   at stderr width. Test a long daily-limit error, narrow and ordinary
   terminals, redirected output and unchanged JSON. Include auth recovery
   with piped stdout and 24-column stderr. The shared renderer currently
   leaves recovery prose unwrapped. Keep login commands copyable.

For each increment reproduce failures first with isolated inputs, inspect
narrow plain output and machine envelopes, then run affected unit tests,
CLI and MCP smoke suites and matching release-binary smoke cases. Update
the affected implementation contracts, including the eligible commands in
`auth.md` and the network validation boundaries in `config.md`. Add release
fragments with explicit impact on both public packages for each visible
change. Record review and CI evidence on each PR. Preserve the existing
paid-request classification and Accounts response mapping.

## Distribution (Phase 6)

The release-binary credential proof, terminal-session attribution, system TLS
trust, and isolated agent eval coverage complete this phase. Packaging, version
generation, and signing belong to [Cutover](#cutover-phase-7-distribution).
Native init and setup follows the TypeScript setup decisions in Phase 5.

### Linux and Windows credential interoperability

The release CLI reads and writes TypeScript credentials in isolated Linux and
Windows keyrings, including Windows chunked records. The Linux release CLI
also runs in a pinned stock image without libdbus. See
[Native auth storage](../implementation/rust-workspace.md#native-auth-storage)
and the [release verification](https://github.com/githits-com/githits-cli/pull/661#issuecomment-7584358994).

### Terminal-session attribution

The local CLI and stdio MCP group tool API requests by agent session or
controlling terminal and preserve the explicit override. The TypeScript host
shares that attribution with local progress relay requests. TypeScript and
Rust use the same precedence and hash inputs. Windows uses terminal markers
and parent-shell fallback. See the [request session contract](../implementation/config.md#request-session-identifiers).

### Native TLS trust

The native CLI uses OS roots and retains certificate and hostname verification.
Linux supports PEM file and directory overrides.
See the [native TLS contract](../implementation/config.md#native-tls-trust).

### Isolated agent evals

The one-off agent eval harness runs the release-built Rust binary through
either local MCP or the isolated skills CLI shim. See
[native Rust comparisons](../../eval/agentic/README.md#native-rust-comparisons).

## Cutover (Phase 7 distribution)

The cutover release notes must tell users how to migrate custom CAs from
`NODE_EXTRA_CA_CERTS` to the [native TLS configuration](../implementation/config.md#native-tls-trust).
The TypeScript CLI retains its Node TLS behavior through cutover.
Also announce the [native proxy extensions](../implementation/config.md#native-proxy-settings), `ALL_PROXY` fallback and CIDR entries in `NO_PROXY`.

### Standalone native previews

Give agent testers downloadable Linux x64 and Apple Silicon binaries before
npm cutover. This is a separate, explicitly approved per-run exception to
the signing gate below. Keep the existing npm and registry workflows intact.
Use the synchronized root version and the launcher's
`src/cli/native-targets.mjs` for runners and triples. Install musl-tools on
Ubuntu for C dependencies. Build locked releases, prove static linkage and
verify the macOS ad-hoc signature, then smoke the extracted archives on
their native runners. Exercise the read-only jobs as optional PR
checks for changes to the preview workflow, setup smoke test or shared target table.

Require the repository owner's explicit approval of each publication.
Only a manual dispatch on main with publication selected may create a
GitHub prerelease at the dispatched SHA. Use a separate write job, two
tarballs and SHA-256 checksums. Never mark it latest or remove older
previews. Use tag `native-v<root>-pre.N` and SemVer build metadata
`<root>+native.N` (N is the workflow run number) in CLI, doctor,
MCP handshake and API attribution. Supply the version only when compiling
a preview. Bypass npm notices and deprecation checks before cache access
and leave installed skill maintenance to stable clients. Verify both
preview and ordinary builds. Document verification, quarantine, shared
credentials, agent setup and parity gaps in the release procedure.

### Unsigned npm rehearsal

Prove that a clean npm install and `npx githits@latest` run the intended
release binary through the real launcher. Run an on-demand CI rehearsal against
a loopback registry for one pinned commit. Use a manual workflow dispatch
with the selected commit SHA, read-only repository access and Actions
artifacts. Land the dispatch-only workflow on the [default branch](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_dispatch)
before its first manual run. Dispatch with that branch as the workflow
`ref` and the full implementation PR head SHA as a required input. Check
out that exact commit in each job and record it in the artifact manifest.
The five builds are a cutover gate outside required PR checks. Keep the
published TypeScript entry point, release workflows and registry untouched until host
parity, tool parity and public API availability are verified. No registry
credentials, signing services, tags, publication or deployment.

#### Approved five-target matrix

Use Node's `process.platform` and `process.arch` for selection. The root
CLI's `src/cli/native-targets.mjs` drives the launcher, platform packages
and [hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners).
Check the images against the pinned Rust and Node toolchains.

| npm os | npm cpu | Rust target | Runner |
| --- | --- | --- | --- |
| darwin | arm64 | `aarch64-apple-darwin` | `macos-15` |
| linux | x64 | `x86_64-unknown-linux-musl` | `ubuntu-24.04` |
| linux | arm64 | `aarch64-unknown-linux-musl` | `ubuntu-24.04-arm` |
| win32 | x64 | `x86_64-pc-windows-msvc` | `windows-2022` |
| win32 | arm64 | `aarch64-pc-windows-msvc` | `windows-11-arm` |

Intel macOS users stay on the last TypeScript version at cutover. Give
the exact version to pin in the release notes for users outside the
matrix. The native launcher has no TypeScript fallback.

Use one static musl executable per Linux CPU. The ARM64 prototype ran on
Alpine, with comparable loopback package batch times on GNU and musl.
Prove both final executables have no ELF interpreter or shared-library
requirements and run each unchanged in pinned Alpine and stock glibc images
without libdbus. Verify DNS, loopback API requests, system TLS trust and PEM
overrides with the existing native TLS fixture. Run the private session bus
Secret Service interoperability fixture against each final executable. A
failure blocks cutover until the approved Linux targets pass.

#### Build and collect one version

1. Root `package.json` owns the CLI version. Extend existing release preparation
   to generate the `crates/githits/Cargo.toml` package version and its
   `Cargo.lock` entry. Include initial synchronization in that increment.
   Check the root version against locked Cargo metadata and generated plugin
   versions before matrix work. Reject drift and invalid versions before
   compilation. Leave the tools crate and independently released
   `@githits/mcp` versions alone. In disposable staging copies of the same
   checkout, seed the TypeScript control at the root version, then set the
   root version to a synthetic higher version `V` for the native candidate
   and to a still higher version for the TypeScript rollback. Regenerate
   and recheck all derived versions in each copy before building. Use the
   exact same inputs in every job. Never push these synthetic versions.
2. Build each target with `cargo build --locked --release -p githits --target <triple>`.
   Record commit, target, version and executable SHA-256. Transfer as an
   archive preserving Unix execute bits. Collect artifacts from this run only.
   Reject missing, duplicate, unexpected, misversioned or mismatched inputs.
   Follow the existing [version guard and artifact collection pattern](https://github.com/githits-com/aigrep/blob/main/.github/workflows/release.yml).
3. Keep the staging script under `scripts/` alongside the existing package
   validator. The bin entry belongs to the root npm package, so keep its
   launcher in `src/cli/` as a dependency-free Node 20 `.mjs` file with
   `// @ts-check`. Copy it verbatim to the staged executable entry only for
   the native candidate. Leave the published bunup build unchanged.
   Leave the private CLI package placeholder unchanged. One target table
   drives CI, packaging and launcher mapping. Stage
   `@githits/cli-<os>-<cpu>@V` with npm `os` and `cpu` restrictions, license
   and only its executable (`bin/githits` or `bin/githits.exe`). Stage
   `githits@V` with exact `optionalDependencies` for every approved target.
   Keep the root Node engine range, public version export and types, package
   metadata, skills and generated assistant assets. Replace the staged bin
   with the Node launcher and omit the TypeScript command bundle and its
   runtime dependencies. Pack outside the workspace with `npm pack --ignore-scripts`.
   Inspect unpacked manifests, allowlists, executable modes, byte hashes and
   asset parity. Reject platform dependency ranges, private workspace
   references and extra bins.
4. The launcher resolves the selected package relative to itself and checks
   its version before spawning the packaged executable without a shell.
   Unsupported targets, omitted optionals and mismatched versions must fail
   on stderr with the target and corrective action. Exercise each case.
   Keep selection local. Do not fetch a binary in an install hook or search
   PATH for GitHits.

#### Exercise the packed launch paths

- The earlier cold-cache prototype resolved `latest` from staged tarballs
  and fetched only the matching platform tarball. Recreate that shape with a
  loopback npm registry serving metadata, integrity hashes and local
  tarballs for the launcher and all targets with `latest` set to `V`.
  Isolate home, npm config, cache, prefix and working
  directory outside the checkout. Give npx its own empty global prefix
  and keep the global install off its PATH. Verify the resolved entry lives
  under the npx cache, since npm can reuse a matching global package.
  Disable audit and external registry access.
  On each native runner use fresh caches for `npx --yes githits@latest --version`
  and `npm install --global --prefix <prefix> githits@latest`. Check the registry log
  for the launcher and only the matching platform tarball. Verify binary
  bytes against the build digest and exercise the installed shims including
  both `githits.cmd` and `githits.ps1`. Import the version and resolve types
  in a separate consumer. Run the pinned Node version on all five targets.
  Repeat fresh and upgrade cases on Linux and Windows x64 with the engine
  floor Node 20.18.1 and its npm 10. Run a Linux x64 `bunx githits@latest`
  launch against the fixture and verify ephemeral behavior.
- Rehearse the normal upgrade and rollback without clearing the npx cache
  or global prefix. Serve the built TypeScript tarballs and their public
  dependency closure locally, with integrity checked against the lockfile.
  Populate both installs at the control version. Move fixture `latest` to
  `V`, rerun the same `npx -y githits@latest` command and repeat the global
  install. Verify the native hash and matching optional package, launch MCP
  and check its version. Move `latest` to the higher TypeScript rollback
  version as a real rollback would. Require both paths to execute that JS
  version with no native binary required. Also start two concurrent npx
  invocations against one empty cache, checking both identities and exits.
- Compare direct binary, installed command and npx. Require version `V` from
  CLI, MCP server identity and `x-githits-client-version` on loopback API
  calls from CLI and MCP. Assert the existing `githits-cli` and
  `githits-cli/mcp` names and agent identity. Keep npm lifecycle variables
  intact. Seed fresh latest and installed-version records in the isolated
  update cache for each launch version, including both TypeScript builds,
  before timing or signal tests. Block and fail on external registry
  attempts, including the native checker's hardcoded npm endpoint.
  For npx assert the ephemeral policy skips the update cache and registry
  check even with a cached deprecation. For installed use, exercise the
  matching version fixture from `update_check_wire`. Test that another
  version's deprecation cannot block startup in the injected-registry
  tests, where a fresh lookup of the installed version is expected. Extend the
  `update_check` release tests to use the compiled `CURRENT_VERSION` against
  their injected loopback registry. Assert `GET /githits/V`,
  `currentVersionStatus.version` in `githits/update-check.json`, required
  update refusal for that version, and separate latest-tag advisory lookup.
  Do not point the shipped checker at a test registry via a new user option.
- Inherit all three streams, environment, cwd and exact argv, including
  spaces, Unicode and literal shell punctuation. Compare success and nonzero
  statuses, redirected JSON and stderr, interactive prompts, MCP initialization,
  a tool call, cancellation and EOF. Keep stdout free of launcher text.
  Test POSIX SIGINT and SIGTERM directed at the launcher and terminal Ctrl-C
  through npm, plus Windows console Ctrl-C where supported. Propagate child
  termination, verify client-observed status against the corresponding
  TypeScript launch path and check that no child or listener survives.
  Model a host stopping stdio MCP by closing stdin and terminating the
  outer npx process (SIGTERM on POSIX, process termination on Windows).
  Observe the native child PID and require its exit in this case too.
- Extend `scripts/cli-smoke-session.ts` to execute actual npm launch paths.
  Compare `x-githits-session-id` against the [session contract](../implementation/config.md#request-session-identifiers)
  for explicit and invalid overrides, Claude and Codex markers, shared and
  separate controlling terminals, Windows Terminal and marker-free detached
  processes. Use the same calling process for CLI and MCP. The launcher adds
  a parent process. Pass `process.pid` and `process.ppid` together in a
  private child environment value `GITHITS_LAUNCHER_PIDS` as decimal
  `launcher,caller`. Document this internal channel in the session contract
  with the implementation. Native attribution uses the caller PID only at
  the parent fallback and only when its direct parent matches the launcher.
  Check a descendant inheriting the value cannot accidentally reuse it.
  Keep precedence, hashing and validation in native attribution. Verify
  fallback against the caller observed at each entry point, never the new
  launcher PID. Use equivalent npm wrappers for the TypeScript control.
  The actual calling shell PID can differ between npx invocations.

Record compressed tarball sizes and compare cold and warm npx time to MCP
initialization with the TypeScript control using the same loopback registry
and runner. Attach the artifact manifest, comparisons and
platform gaps to the rehearsal PR.

### Distribution prerequisites outside the rehearsal

Before stable distribution, macOS Developer ID signing and notarization need
the Apple Developer account. Windows needs approved Authenticode signing and
timestamping. Linux can use npm integrity and provenance. Those steps and
any publication require separate approval.

Release candidates and 1.0.0 require Developer ID signing with a stable
designated requirement on macOS. An ad-hoc signature ties keychain trust to
each build, so every upgrade asks for keychain access again. Open items:

- The Apple Developer account does not exist yet.
- Expect one authorization when the Rust binary first reads keychain items
  created by the Node CLI. Verify how many dialogs a user sees.
- Decide whether to explain that prompt or to save the item again from the
  Rust identity after approval.

## Phase-boundary reorientation

After each merged increment, run `/next-steps` against `origin/main`. It
reconciles this plan with what shipped, re-checks assumptions and decisions,
and adds detail only for the next one or two phases.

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
