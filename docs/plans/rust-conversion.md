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
| Rust reads and writes the keychain entries the TypeScript CLI wrote | macOS read existing logins during the spike. A Linux ARM64 release build with the current adapter completed a private Secret Service round trip. Windows native interoperability is open. | Run the proposed release binary in isolated Windows Credential Manager and Linux Secret Service stores and verify refresh writes and logout in both. | [Linux and Windows credential interoperability](#linux-and-windows-credential-interoperability) |
| Config field validation matches TypeScript for incorrectly typed `auth` and `auth.storage` | Decide whether to fix TypeScript accepting a non-table `auth` value, such as a TOML date, before matching its behavior. | Port config parsing and validation. | Host features (phase 5) |
| The public API path is efficient enough for each tool | Package info and grep measured. Other tools remain unverified. | [Package-info timing](https://github.com/githits-com/githits-cli/pull/599), [batch timing](https://github.com/githits-com/githits-cli/pull/600) and the [spike report](https://github.com/githits-com/githits-cli/pull/603#issuecomment-7523496116). Measure each tool as it is ported. | Each tool port |
| The public API data covers every field each TypeScript tool shows | Known [public API gaps](#public-api-parity) for `pkg info`, `grep`, `read`, `list` and `search`. Other tools remain unverified. | Field contract table per tool | Each tool port |
| Porting rate and total effort | The spike measured the rate for package info and grep. The later tool mix still determines total effort. | [Spike report](https://github.com/githits-com/githits-cli/pull/603#issuecomment-7523496116) and each tool port | Each tool port |
| An external host can embed `githits-tools` without depending on the binary | Verified by the spike part 1 embedding test. | `crates/githits-tools/tests/embedding.rs` | Spike part 1 |
| The pinned Rust MCP SDK can match TypeScript's oldest legacy negotiation | Verified. The supported-revisions override echoes `2024-10-07`. | [TypeScript and Rust legacy and modern wire comparison](https://github.com/githits-com/githits-cli/pull/641) | Host features (phase 5) |
| The native binary and npm package must report one version from a single source | Root `package.json` already owns the npm release version and generated plugin versions. The native CLI currently repeats it in `crates/githits/Cargo.toml`. | Derive the native Cargo and platform-package versions from the root version and check the packed artifact. | [Distribution](#distribution-phase-6) |
| Linux distribution without a preinstalled D-Bus library | The current native release build requires `libdbus-1.so.3`. A Rust D-Bus proof preserved interoperability and removed the shared library dependency. Its existing keyring adapter uses the deprecated zbus 5 crate family. | Choose a maintained Rust adapter, then repeat the release keyring and no-libdbus tests without any new dependency-policy exceptions. | [Linux and Windows credential interoperability](#linux-and-windows-credential-interoperability) |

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
| 6 | Distribution | npm package launches per-platform native binaries (macOS, Linux, Windows); release pipeline rehearsed without publishing | Stable native auth and attribution to start. Phases 4 and 5 complete before cutover. |
| 7 | Cutover | Short TypeScript freeze; the Rust release replaces the TypeScript CLI, expected as a major version; TypeScript CLI code removed | 6; public API generally available |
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
tracks documentation heading selectors, symbol suggestions and messages,
explicit symbol selectors on full non-GitHub URLs, continuation actions,
release correspondence and typed recovery.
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
bundled groups. The native CLI and MCP share the formatter and replay typed
version alternatives. Development parity records the remaining gaps in
registry coverage, assessment and publication provenance, per-artifact
evidence, source details, and transitive and related advisory reports.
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
Latest version, per-advisory publications and assessment, statement evidence,
ranking, migration guides and Pub admission remain public API gaps. Standalone
changelog statements differ from upgrade review's range analysis.

Rust `resolve` and `resolve_target` rank packages, repositories and documentation
sites through the public target resolution route. Both hosts keep rank and
ambiguity evidence, avoid unsafe continuations, and share the TypeScript
descriptor. See the [public client and field contract](https://github.com/githits-com/githits-cli/pull/635)
and [native hosts](https://github.com/githits-com/githits-cli/pull/636).
Distinct producer replay locators and Pub filter admission remain public API
gaps. Production host comparison and measurement remain open pending working
[credential retrieval](https://github.com/githits-com/githits-cli/pull/636#issuecomment-7567340646).

Rust `example` and `get_example` generate and save examples through the public
example route. The CLI, MCP and embedding library preserve Markdown, reference
attribution and saved identity. The public API still lacks native read
locators, the explanation flag, language suggestions and live progress. An
explicit `--explain` is rejected before generation. See the
[generated examples contract](../implementation/rust-workspace.md#generated-examples).

Later tool ordering and research progress stay at outcome level until
reorientation.

## Phase 5: Host features

### Credential storage, status, logout and refresh

A user already signed in with TypeScript can continue using Rust tools and
inspect or clear the same login. The Rust binary owns user credentials and the
OAuth lifecycle. The public API client and embedding library still receive
bearer credentials from the host. Native MCP protocol and Skills work proceeds
independently through the existing tool entry points.

1. Keep the existing credential read path and port the writable file
   migration it uses. Add the client entry operations and keychain writes
   with the commands that first call them. Preserve
   `GITHITS_AUTH_STORAGE` precedence, the canonical and legacy configuration
   lookup, and the MCP URL namespace, including trailing-slash normalization.
   Read and update the TypeScript version-1 `auth.json` and `client.json`
   documents at the same XDG or Windows APPDATA paths. Preserve records for
   other URLs, adopt the legacy plaintext candidate rules, keep rewrites
   atomic, and cap POSIX credential permissions at 0600. Reuse keychain service
   `githits` and accounts `v1:tokens:<url>` and `v1:client:<url>`. Keep the
   Windows chunk sentinel and chunk accounts and the Linux Secret Service
   entry attributes compatible with the TypeScript keyring. Missing keychain
   entries and inaccessible keychains are distinct outcomes.
2. Share the existing per-user `~/.githits/auth.lock` protocol with
   TypeScript. File reads that migrate records and all auth mutations use the
   same lock. Keep token comparisons, load-after-lock, and atomic writes
   inside that boundary. Test cross-process exclusion, abandoned locks,
   Windows handoff, and concurrent writes by both hosts to one fake auth
   directory. Commit the cross-host mutation fixture with refresh and logout
   so it exercises a real write path. Use fixture keyring adapters and
   temporary directories.
3. Add `githits auth status` and `githits logout` through the credential store.
   Match the exact status text and exit behavior for environment token,
   missing, current, refreshed and expired credentials. Status with an
   environment token skips config and local credential access. Logout works
   with invalid auth config and clears the selected namespace in both active
   and inactive stores, the legacy files and the session metadata. It
   preserves other namespaces and records the existing secret-free logout
   diagnostic. Match TypeScript's best-effort handling of unavailable stores.
4. Refresh on the same host credential path used by the ported tools. Use
   OAuth discovery at the MCP URL and exchange the saved client registration
   and refresh token at the discovered token endpoint. Preserve rotation,
   timestamps, the 90 percent proactive threshold, and the distinction
   between retryable failure and terminal invalid grant or client rejection.
   Reload under the shared lock, preserve concurrent logins, and reuse a
   still-valid access token after a transient proactive refresh failure.
   `auth status` refreshes only an expired token. Match TypeScript's single
   refresh and retry after a rejected OAuth bearer at the authenticated
   request boundary. Explicit environment tokens skip refresh and local
   credential access. Keep OAuth validation and I/O lazy for help and
   local-only paths.

Acceptance uses captured TypeScript output with fake clocks, keyrings and
stores plus a local OAuth fixture. Verify credential records in both
directions, exact status/logout stdout, stderr and exit results, rotation and
recovery, invalid configuration, namespace isolation and no secret in errors
or diagnostics. Try read-only checks with the user's existing production and
development logins. Record a stalled credential lookup without substituting a
different login. Test logout and expired-session refresh with fixtures only.
Carry the storage invariants into [auth.md](../implementation/auth.md) and
[config.md](../implementation/config.md) as they land.

Personal-token admission by the public API remains unverified. Resolve that
with an authorized public API probe before cutover. Whether to reject a
non-table `auth` value such as a TOML date consistently in both hosts remains
a config-validation decision. Preserve the existing Rust config policy until
that decision and use malformed config fixtures for the recovery paths.
Decide before cutover whether to carry over `githits auth token` for command
substitution. Use synthetic credentials in its verification.

### Browser login

Port `login` from `src/commands/login.ts` after the credential store and
refresh. Preserve OAuth discovery, saved client registration and re-registration,
PKCE state and callback validation, loopback and remote callback options,
`--force`, and the CLI's noninteractive and browser follow-up behavior.
Acceptance compares fresh login, an existing login, cancellation and callback
or registration failure with TypeScript using a local OAuth server and a fake
browser. Both hosts consume credentials saved by the other. Continue to defer
browser startup on help and paths that need no login.

### Settings and doctor

Native Settings uses the self-scoped Accounts API with the setting names and
validation from `src/commands/settings-schema.ts`. The auth host owns TOML and
environment precedence for credentials. Settings writes affect the account and
the existing OAuth refresh may persist rotated credentials. The command keeps
the [TypeScript text, JSON and confirmation contract](../implementation/cli-commands.md#githits-settings).
Native Doctor exposes schema-version-1 JSON and text using the
[redacted diagnostics contract](../implementation/cli-commands.md#githits-doctor).
The host owns runtime and service reporting. Auth owns config precedence and
the read-only snapshot of existing canonical and legacy files. The paired
config-validation fix remains open in the auth section above.

### Update check

Port the invocation policy and bounded notice flush from
`src/cli/update-check.ts` and the npm registry cache from
`src/services/update-check-service.ts`. Preserve the XDG update-check file,
success and failure windows, required-update behavior, and suppression paths
from [update-check.md](../implementation/update-check.md). Compare fresh,
cached, stale and offline paths using a fake clock and registry. Version-source
changes for distribution remain Phase 6 work.

### Init and setup

After browser login and account settings, port the setup flows from
`src/commands/init/` using the canonical guidance assets and current agent
definitions. Match interactive and `--yes` setup, project and user scope,
`--skip-login`, guidance opt-in and opt-out, and machine-readable
`--detect-agents` and `--install-agents`. Use isolated agent homes and project
fixtures to compare setup, repeated runs, and recovery with TypeScript,
including file changes and the CLI/MCP route selected for each supported
agent. Reorient against the TypeScript setup PRs before detailing this slice.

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

- Run the native Windows parent-PID fallback when Phase 6 builds Windows
  binaries, or earlier if Rust CI adds a Windows job. The helper has
  cross-compiled for Windows.
- Port installed-skill auto-upgrade at `githits mcp` startup with init and
  setup. The general native registration smoke still stops at its
  installed-skill upgrade assertion.
- Run the agent eval launcher against the native binary during Distribution
  or Cutover (Phases 6 and 7). The local launcher currently starts TypeScript.

## Distribution (Phase 6)

Rehearse the native npm distribution while the published CLI remains TypeScript.
The host owns storage and attribution. Release tooling owns a single release
version, the platform matrix, the artifact manifest and packaging. The npm
launcher resolves its installed binary and forwards the invocation. The
credential and launcher proofs can proceed while TypeScript init changes and
the native setup port are in flight. Cutover still requires both host and tool
parity. The rehearsal delivers only local tarballs and Actions artifacts.

### Linux and Windows credential interoperability

Run the release-profile Rust CLI against credentials created by the production
TypeScript storage adapter. `scripts/cli-smoke-auth.ts` already exercises a
loopback OAuth stub and file storage from the CLI entry points. Reuse its
invocation and refresh fixtures where they fit. A disposable Linux ARM64 run
confirmed that the current release binary reads TypeScript entries, saves a
rotation TypeScript can read, and clears both entries on logout. The same
binary failed before `--version` in an image without `libdbus-1.so.3`. The
next proof uses the candidate adapter and the repository's CI runners.

1. Use the existing `ci / Test / windows-latest` runner as the isolation boundary
   for Windows Credential Manager. Its disposable Windows logon profile and a
   unique fixture namespace isolate credentials. Redirecting `HOME`,
   `USERPROFILE` and `APPDATA` only isolates GitHits files. Install the pinned
   Rust toolchain in that matrix leg and build `githits` in release mode. Seed a
   short record and a record over the Windows limit using `KeychainAuthStorage`
   and `ChunkingKeyringService`. Assert through the real keyring entry that the
   long value uses the chunk format. Include a chunked client registration to
   prove refresh can read both record types.
2. Use the existing `ci / Rust` Ubuntu runner for Linux. Start a private
   `dbus-run-session` inside fresh home and XDG directories. Start and unlock a
   Secret Service daemon in that session using a fixture password. Assert the
   `org.freedesktop.secrets` service is reachable. Check the fixture entries and
   their removal by lookup in that service, independent of GitHits, so the
   kernel keyring fallback cannot produce a pass. Missing, locked or stalled
   stores fail the proof. Keep the fixture bounded and clean up its session and
   daemon on either outcome. Both credential proofs fit in these existing jobs
   with the pinned Rust toolchain, Node/Bun and standard OS packages. Expect
   additional cold release-build time on each job. Measure the Windows cost
   before changing caching or the job layout.
3. Use a fresh loopback MCP URL as the storage namespace in each fixture. Read a
   current TypeScript token with native `auth status`, then let an expired token
   reach the loopback refresh endpoint with the TypeScript-written client and
   refresh token. Verify that TypeScript reads the rotated fields the native
   binary wrote. Exercise both directions across the Windows chunk threshold
   and verify retired chunk entries are gone after replacement and logout.
   Report equality checks and store transitions without printing record data.
   In the Linux private session, run an opt-in release-mode Rust test that
   creates a native keychain item when the namespace has no entry. Read that
   item through TypeScript `KeychainAuthStorage`. This covers item creation
   independently of the browser login port and uses no public test command.
4. Keep Linux on Secret Service while removing the C D-Bus dependency.
   A disposable release build using `zbus-secret-service-keyring-store 1.0.1`
   repeated the TypeScript round trip. Help, version and an environment-bearer
   loopback request ran in a clean image with no libdbus. Licence checking
   passed, but the crate pulls in three zbus 5 packages marked unmaintained
   after their consolidation into zbus 6. The existing maintenance-advisory
   gate rejects that graph. [Upstream transition](https://github.com/z-galaxy/zbus/issues/2043).
5. Prefer a small Linux adapter behind the host's existing `Keyring` trait,
   using the maintained [Secret Service 6 client](https://docs.rs/secret-service/6.0.0/secret_service/).
   Its resolved graph passes the existing advisory, licence, source and ban
   checks. Use its blocking encrypted Secret Service API from the host's
   existing blocking calls. Preserve the service and username search, default
   collection write, existing item updates, duplicate-entry handling, and
   fallback to Linux keyutils only when Secret Service construction fails.
   Preserve unlocking locked search matches and unlocking the collection before
   item creation. The headless fixture uses an already-unlocked collection.
   Cover both unlock operations with focused adapter tests, including a refused
   unlock that stays an access error and never triggers keyutils fallback.
   Keep the credential record and storage layout unchanged. Prove the same
   live round trip with this adapter and verify `readelf -d`, help, version
   and an environment-bearer loopback request without system libdbus headers
   or runtime. Include notices for distributed dependencies.

Using the published keyring adapter after its zbus 6 migration would avoid
maintaining a GitHits adapter. Its published release and upstream main still
use zbus 5, with no verified release date for the switch. Accepting a temporary
exception for its three informational maintenance advisories is a smaller
patch but adds policy exceptions and an upgrade obligation. Prefer the Secret
Service 6 adapter unless a compatible upstream release is available first.

Keeping the current dynamically linked adapter requires users to install
libdbus even for help. Shipping the shared library or statically linking
vendored libdbus keeps the current adapter but distributes C D-Bus code under
its own [dual licence](https://dbus.freedesktop.org/doc/COPYING), distinct from
the Rust binding. Neither AFL-2.1 nor GPL-2.0-or-later appears in the workspace
licence allowlist. The AFL route needs review of notice and attribution,
source availability and its recipient assent clause before it can be selected.
The GPL route requires a compatible distribution model and corresponding
source. A C D-Bus distribution would need an approved licence decision in
addition to the package and interoperability work.

Acceptance is two successful same-head keyring round trips against the release
binary and a Linux artifact that boots and sends a request without libdbus.
Record the job and release binary identity, fixture assertions, dependency
check and runtime dependency inspection on the PR. Estimate 100–250 lines of
native implementation and 300–550 lines of fixture and CI wiring. Host auth
continues to own the credential format and storage config.

Run the credential checks on pull requests in the existing Linux Rust and
Windows test jobs with `cargo build --locked --release -p githits`. When the
adapter lands, remove the Linux job's `libdbus-1-dev` build dependency and keep
the Secret Service fixture packages for the storage test. Inspect ELF
dependencies on Linux. For the process launch proof, use a digest-pinned stock
Ubuntu 24.04 runtime image, which was verified to have no libdbus. Configure
its temporary trust store for the loopback fixture as needed. This image runs
inside the existing job and needs coordinator approval. ELF inspection alone
would establish the absence of the link but leave runtime behavior unproven.

### Version and npm launcher rehearsal

1. Keep root `package.json` as the authored CLI version. The current release
   job, generated plugin manifests, root MCP registry entry and npm update
   check already follow it. Generate the native crate version and its lockfile
   record during release preparation. Make the rehearsal reject a mismatch
   before building. Keep Cargo metadata and `CARGO_PKG_VERSION` aligned with
   the executable. Verify the packed npm version, platform package version,
   `--version`, MCP server version, API attribution, npm deprecation lookup
   and update-cache version. Preserve the existing package-runner markers and
   update eligibility. Cargo as the source would require changing the existing
   npm and plugin release entry points. Reading npm metadata solely into a
   build-time override would leave Cargo metadata with a second version.
2. Stage a `githits` tarball with a Node `bin` launcher and exact-version
   `optionalDependencies` on the platform tarballs. Existing `@napi-rs/keyring`
   uses this pattern. Each package declares npm `os` and `cpu`, and `libc` if
   Linux targets actually require separate libc packages. The launcher selects
   the installed binary relative to itself, reports the platform and package
   when missing or unsupported, passes arguments without shell expansion, and
   preserves stdio and exit status. Test interrupt and stdio MCP shutdown on
   each OS. On POSIX, test `SIGINT`, `SIGTERM` and `SIGHUP` sent to the
   launcher, plus Ctrl-C from a terminal. Preserve signal termination and
   check that the native child exits in both cases.
   Keep the parent package's normal metadata and npm entry names.
   Build and pack with the existing Aigrep Rust pipeline's early version check,
   native target build and artifact collection. [Aigrep release workflow](https://github.com/githits-com/aigrep/blob/main/.github/workflows/release.yml).
   Rehearse normal npm install and `npx githits@latest`
   resolution via ephemeral loopback package metadata and these exact tarballs.
   The test fixture serves metadata and artifacts only. It needs no registry
   deployment, publishing credentials or npm publish operation. A packed
   fixture already resolved `npx githits@latest` and downloaded the matching
   platform package on macOS ARM64.
3. Keep session precedence in `crates/githits/src/attribution.rs`. An explicit
   `GITHITS_SESSION_ID` override and existing inferred environment markers
   still win. A bare binary still uses its native parent. The launcher carries
   only internal context for selecting the original invoking shell in the
   parent-PID fallback. The host chooses and hashes that identity using the
   current rules. Never expose raw IDs. An offline packed-launcher probe on
   macOS (Node 26.15, npm 11.21) observed direct launchers parented by the shell
   and two `npx` launches parented by separate `npm exec` processes, each one
   hop from the same shell. Linux ARM64 (Node 22.16, npm 10.9) adds a `sh` hop
   underneath npm. Capture the native Windows shape before choosing its
   ancestry check. Keep traversal bounded to the launcher path seen in
   supported npm runs. TypeScript hashes `process.ppid`, so separate `npx`
   runs currently get separate IDs. The governing plan's same-shell contract
   calls for direct, installed and `npx` invocations to group together on the
   wire. Confirm that contract with the coordinator. The smaller option is to
   carry only the launcher's immediate parent, matching TypeScript's existing
   launch-by-launch result and leaving `npx` sessions separate. Prefer this
   for parity unless the coordinator approves a TypeScript-first change for
   same-shell `npx` grouping. That change would depend on npm ancestry that
   differs by platform. Other package runners would need their own evidence.
   Test distinct shells, explicit overrides and terminal markers in either
   case. Include a
   Windows native direct-binary case for the existing parent helper. Use a
   child process on the supported Node range. `process.execve()` arrived in
   Node 22.15 and excludes Windows.
   [Node process API](https://nodejs.org/download/release/latest-jod/docs/api/process.html#processexecvefile-args-env).

The proposed rehearsal builds the release profile for macOS, Linux and Windows
on x64 and arm64. Run it on pull requests that change the staging or rehearsal
files and record the exact pull request head used for the artifacts. Add manual
rehearsal at a requested revision once the workflow is on the default branch.
[GitHub workflow trigger requirements](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow).
The repository already uses Linux x64, Windows x64 and macOS arm64 runners.
The full matrix adds native Linux arm64, Windows arm64 and Intel macOS runs.
Use standard hosted labels, pending coordinator approval of the three extra
build and smoke jobs. A three-package rehearsal on the existing runner types
is cheaper but leaves those architectures outside the tested cutover set.
[GitHub runner labels](https://docs.github.com/en/actions/reference/runners/github-hosted-runners).
Prefer one static musl Linux artifact per architecture if it passes the Secret
Service and runtime checks in glibc and musl images. The zbus 5 ARM64 probe
produced a static ELF that ran help and version on Alpine 3.23. Repeat the
build and runtime checks for the maintained adapter in digest-pinned stock
Ubuntu 24.04 and Alpine 3.23. An ARM64 release probe with the same six-package
loopback fixture found comparable startup and request times for GNU and musl.
A GNU pair plus a musl pair adds two outputs and requires a measured glibc
floor. A GNU build on the newest Ubuntu runner sets no verified compatibility
floor for older systems.
Confirm the supported platforms at cutover. The current TypeScript dependency
also carries FreeBSD and additional architectures, and the conversion plan
does not yet state whether those are product-supported.

Verify HTTPS as well as startup in the Linux images. The stock Ubuntu image
has an empty system trust store. The Linux probe reached an HTTPS fixture when
its CA was supplied via `SSL_CERT_FILE`, and failed before the handler when
using `NODE_EXTRA_CA_CERTS` alone or the empty store. Node supplies a bundled
set of trusted roots and supports an additional CA file. The native API client owns the
trust contract. Before cutover, confirm whether to preserve the npm behavior
with bundled trusted roots where needed and support for the additional CA
file, or require system roots and document how to migrate custom CAs. Rehearse
default trust, an additional private CA, and rejection of an untrusted
certificate on the chosen targets. A broader client change gets its own
increment if it would otherwise exceed the implementation limit.

The rehearsal runs unsigned. Before public cutover, propose signing the macOS
executable with Developer ID, hardened runtime and timestamp, then notarizing
the exact distributable and verifying Gatekeeper on a clean Mac. Validate a
supported container if stapling is required for offline verification.
[Apple's notarization procedure](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)
covers the distribution conditions. Recommend timestamped Authenticode on
Windows and test the actual download and npm install on a clean Windows host.
Signed artifacts identify the publisher, while SmartScreen can still warn for
a new binary with little reputation and managed policies can block execution.
[Microsoft's SmartScreen guidance](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)
describes the distinction. Linux uses npm integrity and the project's existing
provenance path. The alternatives are npm-only unsigned distribution with
different OS trust prompts, or platform signing with a certificate, signing
operation and OS verification. Approve signing ownership and costs before
introducing a signing service or new credentials.

Acceptance is a staged install and `npx` run of the right artifact on every
agreed target, one reported version and stable session grouping, valid CLI and
MCP startup, and a pass in the Linux no-libdbus environment. User-facing
documentation records tested targets and the release process. The release
workflow continues to publish TypeScript until cutover approval. Estimate
700–1,200 lines of implementation and workflow changes, plus fixtures. Split
version and package generation from the launcher and ancestry proof if actual
implementation approaches 1,500 lines.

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
