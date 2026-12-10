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
| Rust reads and writes the keychain entries the TypeScript CLI wrote | Release tests exercise isolated Windows Credential Manager and Linux Secret Service. macOS read existing logins during the spike. | [Native auth storage](../implementation/rust-workspace.md#native-auth-storage) | Distribution prerequisites (phase 6) |
| Config field validation matches TypeScript for incorrectly typed `auth` and `auth.storage` | Decide whether to fix TypeScript accepting a non-table `auth` value, such as a TOML date, before matching its behavior. | Port config parsing and validation. | Host features (phase 5) |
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
| 6 | Distribution prerequisites | The native release reads and writes existing credentials, preserves terminal session grouping and adopts system TLS trust | Stable native auth and attribution to start. |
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
cached, stale and offline paths using a fake clock and registry. Distribution version-source changes belong to the cutover rehearsal.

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

- Run the native Windows attribution fallback in the terminal-session proof.
  The existing parent helper has cross-compiled for Windows.
- Port installed-skill auto-upgrade at `githits mcp` startup with init and
  setup. The general native registration smoke still stops at its
  installed-skill upgrade assertion.
- Run the agent eval launcher against the native binary during Distribution
  or Cutover (Phases 6 and 7). The local launcher currently starts TypeScript.

## Distribution (Phase 6)

Complete the native host prerequisites while the published CLI remains
TypeScript. The release-binary credential proof comes first, followed by
terminal-session attribution and TLS trust in separate PRs. The packaging and
signing rehearsal belongs to [Cutover](#cutover-phase-7-distribution). Native
init and setup follows the TypeScript setup decisions in Phase 5.

### Linux and Windows credential interoperability

The native Linux host uses the maintained Secret Service 6 client behind
the existing host keyring interface. See
[Native auth storage](../implementation/rust-workspace.md#native-auth-storage)
for backend selection, compatibility and the fixture procedure. The existing
Linux Rust and Windows Test jobs require release-profile interoperability with
TypeScript-written credentials in isolated system keyrings. Linux also requires
the release CLI to load and send a loopback request in a pinned stock image
without libdbus. Windows covers the TypeScript chunk format in both directions.
No version or npm packaging changes are needed for this proof.

### Terminal-session attribution

Use the terminal session as the fallback source for inferred identity. Calls
from one terminal session send the same ID. Preserve the existing
`GITHITS_SESSION_ID` validation and precedence, and keep hashing inferred
identities before they reach the wire. Retain the agent and terminal markers
that already identify a session. Keep raw identities out of diagnostics.

Before implementation, capture the exposed identities for a persistent Unix
terminal session, separate sessions, and a real Windows console or terminal
session. Check what BSD and Linux session or controlling-terminal information
and Windows console information remain visible across fresh shells. Run the
same comparison with agent hosts that create a new shell for each command.
Some unattended hosts have neither a controlling terminal nor a shared marker.
Document the observed fallback for each tested host.

Implement the verified behavior in the canonical TypeScript session resolver
and the native host's attribution code in one paired PR. Use loopback API
headers to verify shared sessions, distinct sessions, explicit precedence and
redaction, including MCP launch shapes that change shell parents. The user's
merge decision applies to the published TypeScript change. Keep the launcher
out of this increment.

### Native TLS trust

Use platform system roots for native TLS. Document how to trust an organization
CA through the operating system and verify which certificate file and
directory overrides the installed Rust client supports on each platform.
The Linux release fixture with no default CA bundle rejected HTTPS when only
`NODE_EXTRA_CA_CERTS` was set and reached the handler when the test CA was
supplied through `SSL_CERT_FILE`. Verify `SSL_CERT_DIR` before documenting it.
Use a private CA fixture to cover accepted trust and rejection of an untrusted
peer. Check the clients that make public API, account, OAuth, and update
requests since those clients also use the native TLS stack. Preserve the
ordinary certificate and hostname verification policy.

Deliver the native TLS changes and configuration documentation in a separate
Rust-only PR after attribution. The cutover release notes must tell users
how to migrate custom CAs from `NODE_EXTRA_CA_CERTS` to the supported system
root configuration. The TypeScript CLI retains its Node TLS behavior through
cutover.

## Cutover (Phase 7 distribution)

Rehearse npm packaging when the native host and tool parity gates are ready
for the switch. Keep root `package.json` as the authored CLI version, and
derive the native Cargo version and exact platform package versions from it.
At the rehearsal, verify one version across the tarballs, CLI version, MCP
server identity, API attribution, npm deprecation lookup and update cache.
Stage the launcher and platform packages with exact optional dependencies so
`npx githits@latest` still loads the correct binary. The local fixture has
proved that a cold npm cache can resolve `latest` from staged tarballs and
request only the matching platform tarball. Review the
[Aigrep release workflow](https://github.com/githits-com/aigrep/blob/main/.github/workflows/release.yml)
for the early version guard and artifact collection pattern.

Decide the supported platform matrix, Linux artifact baseline, and signing
configuration when the cutover work starts. A static musl ARM64 prototype
ran on Alpine, and the same loopback package batch had comparable timings
on the GNU and musl prototypes. Verify the final portable artifacts against
the maintained Secret Service adapter and the selected TLS trust policy.
The launcher preserves stdio, exit status, supported signals and the settled
terminal-session attribution across actual npm launch paths.

Rehearse pinned artifacts in CI before the switch. Validate the intended
Developer ID signing and notarization path on macOS and the approved
Authenticode and timestamping path on Windows. The unsigned rehearsal uses
local tarballs and Actions artifacts. Signing services, publishing, tags,
and registry changes require their own approval. Linux can use the existing
npm integrity and provenance path.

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
