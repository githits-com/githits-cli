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

At native cutover, retire the legacy `docs` group. Keep the TypeScript
commands until then. Check both help inventories and the native
[migration errors](../implementation/unified-read.md) in text and JSON.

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
history, recent changes and security coverage gaps behind selectors.
Native info now uses `advisory_history.total` for all-release history. Complete
the remaining overview output alongside the package-info selectors and batch
migration. Compare CLI and MCP text at 80 and 40 columns and the JSON evidence.

- Show **License context** and license provenance for selected releases,
  including when compact batch headers omit the license.
- Render **Records** and **Empty** source coverage, including unchecked and
  untracked publishers, from corpus checks.
- Include the source-ref note and publisher recovery guidance when coverage
  gaps report no eligible public source ref for the inspected release.
- Include recent package advisories in verbose text and JSON.

The approved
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
The native compact header still includes the upstream commit. Move it to
verbose text to match TypeScript, retaining it in JSON.
Native upstream release guidance requires the public API to expose bundled
upstream release checks and candidate package comparisons. Once available,
verify both native hosts against the
TypeScript CLI and MCP for fixed releases, no fix through the newest checked
release, and incomplete checks, including a known fix with a coverage gap.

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
up to two confirmed findings per target. Native detailed text and JSON include
direct and transitive original links. The [native lifecycle formatter](../implementation/rust-workspace.md#embedding)
shares security support across package info, vulnerability reports and upgrade
reviews. The native hosts now use the
[public aggregate statement selectors](https://github.com/githits-com/githits-public-api/pull/208)
for range evidence, risk counts, stable text ranking and migration guides.
Compact batches request coverage without items. Detailed text and JSON share
the standalone changelog renderer and projection without paging or a second
request. See the [native contract](../implementation/rust-workspace.md)
and the [MCP client size limit](open-backlog.md#mcp-output-size-for-large-upgrade-reviews).
Latest version, advisory assessment and Pub admission remain gaps.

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
cover these paths.
See [Native Research](../implementation/research.md#native-cli-and-mcp).

### Native advisory lookup by ID

Before cutover, once production supports both selectors, compare
[`githits vulns`](../implementation/advisory-lookup.md#native-command)
against TypeScript on production for a GHSA with a project original,
an alias and an unknown ID. Check both text and JSON, compact and verbose,
alongside stderr and exit status. Keep the exact root help inventory.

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
supports command substitution. Both CLIs report refresh outages without
asking users to sign in again.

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

Preserve HTTP 429 advice and `Retry-After` during native OAuth client
registration and code exchange as TypeScript does.

### Interactive automatic sign-in

The native CLI reuses standalone browser login for eligible interactive
commands, including Settings after local validation and confirmation.
See [Interactive automatic sign-in](../implementation/auth.md#interactive-automatic-sign-in)
for the shared terminal, metadata, continuation, and error behavior. Init
uses the same browser flow after consent in guided setup.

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
   The merged TypeScript editors and their whole-file fixtures define
   the byte contract. Direct library edits changed compact JSON layout,
   TOML line endings and YAML indentation. Use source ranges from parsers
   already in the lockfile. Never regenerate an existing nonblank document.
   Keep each format's edits inside the CLI host's `init::config` module.
   Share only the file transaction. Public setup and recovery output belong
   to the later staged and terminal callers.

   - **File transaction and JSON/JSONC.** Accept a resolved file route,
     including the file step of a composite. Use the catalog key, spelling
     and ordered shape. Exclude command routes and directory installs.
     Read UTF-8, treating only a missing file as absent. Reuse classification
     on the current text for install. Reject failed probes and disabled installs.
     Removal checks the server map for matching names, including disabled
     or malformed entries. Skip writes for equivalent installs
     and absent removals. Compute the intended object by changing just the
     matching keys. Reparse and compare before committing, then recheck the
     persisted file. Preserve the observed change on a verification failure.
     Resolve existing links and replace their targets via a temporary file
     in the same directory, retaining existing Unix permissions and using
     mode 0600 for new files. Invalid UTF-8 prevents editing. Removal can
     use replacement decoding only to confirm absence. On a
     missing setup path distinguish a new file from a dangling file or
     ancestor link before creating directories. Check nested paths such
     as a missing `~/.config` target above Zed. Refuse a dangling link,
     reporting the link and missing target. Removal with no target is an
     unchanged result that creates neither a file nor a directory.
     Use `jsonc-parser` property and punctuation spans for inline and
     multiline insertion, replacement of the first matching key and value,
     and removal of variants, gaps and commas. Follow the documented rules
     in `init-guidance-and-expanded-agent-support.md`. Render fresh JSON
     only for missing or whitespace-only files.
   - **Codex TOML.** Declare the locked `toml_parser` version directly.
     Use parser event spans for quoted and dotted paths, tables, descendants and
     inline members. Match statement deletion, retained comments, empty
     parent and appended table behavior in `toml-server-edit.ts`.
   - **Hermes YAML.** Declare the locked `granit-parser` version directly.
     Use mapping and scalar event spans for block and flow edits. Read
     comments and separators in the source gaps between those spans.
     Match explicit keys, implicit nulls, footer comments and empty sections
     in `yaml-server-edit.ts`. Reject edits that change unrelated aliases.

   Check the captured inputs into Rust test data. Exercise the current
   TypeScript handlers under isolated homes from `compare_init_hosts_*`
   tests selected by the existing Linux and Windows CI steps.
   Compare every captured operation
   byte-for-byte, covering compact and commented files, CRLF, BOM, trailing
   separators and last removal. Exercise add, migration, rerun, removal,
   malformed input, links, modes and failed writes with isolated fixtures.
   Compare the actual catalog shapes for user and project routes against
   the TypeScript handlers. The assumption is that these operations edit
   one file at a time. Atomic replacement does not serialize concurrent
   writers or roll back earlier successful actions.
5. **Command and composite changes.** Match ordered Claude/Gemini legacy
   cleanup, scoped replacement, Pi adapter, Q and Codex native command
   behavior. Verify state after mutations, including shared Claude/Pi
   project files, failed steps and reruns. Hosted Codex edits TOML directly.

   Start the user-level command executor independently of the file editors.
   The host's init module resolves a selected CLI route from the catalog,
   scan and requested operation. Use that single ordered list for previews,
   execution and per-command outcomes. Preserve the resolved Q executable,
   Claude's just-in-time user entry check, and legacy cleanup order for
   Claude and Gemini in both profiles. Match local Codex and local Q. Stop
   on setup failure and retain earlier changes. After a successful removal,
   keep subsequent cleanup failures as warnings. Rescan to verify completed
   setups and removals. Keep selection, recovery copy and public command
   wiring with the staged and terminal callers.

   Keep runtime argv construction in a separate init executor module,
   using catalog identities, the existing launch invocation and hosted URL.
   Scope dead-code allowances to unwired code as detection lands. Refuse
   failed scans and disabled installs before launching anything. Allow
   explicit removal of disabled entries. Reuse the Claude classifier for
   presence so the pending JSONC and disabled-entry changes apply there too.
   Run mutations without a probe timeout. Match the TypeScript Windows
   shim escaping and missing-command handling, including Q's JSON argument.

   Prove the executor against the TypeScript factories and CLI handlers
   using isolated stub commands. Compare exact arguments, call order,
   changes, warnings, failures and post-check state for fresh installs,
   replacement, reruns, missing legacy entries, partial failures and removal.
   Exercise absent, present and invalid Claude preconditions, disabled
   settings, already-present and already-absent output, removal order and
   verification after successful or unchanged setup and actual removal.
   Use the existing compare_init_hosts CI step including Windows shims.
   Confirm that file routes cannot execute commands. This assumes only the
   four current CLI adapters and user scope, checked against the shared
   catalog.

   **Complete selected MCP routes after the file editors.** Extend the
   existing init executor's ordered plan to represent a command or a file
   step. The caller supplies scope. Install uses the scanned profile,
   user removal always uses local definitions. Use the
   same steps for preview, execution, changes and partial failure. The
   executor owns order and overall verification. The file transaction owns
   preflight, exact bytes and persisted-file verification. Preserve typed
   file errors for later recovery output. No second catalog or public
   command wiring in this increment.

   - Hosted Amazon Q and Codex use their user files. Project routes use
     project files, never user command replacements. Check unsupported,
     manual and blocked installs without mutating. The file transaction
     decides removal by key even for malformed entries and legacy Claude
     Desktop files. A failed command probe blocks command removal. Check
     Pi's adapter separately for removal since a failed composite scan
     cannot distinguish a malformed entry from an adapter probe failure.
     With Pi present, a failed adapter probe permits removal of a
     verified file entry only. Report failure with the file change and
     skipped adapter. Test this separately from missing Pi.
   - Pi uses the discovered executable, including absolute paths. On setup
     check the adapter immediately before installation, skip an installed
     adapter and check the file independently. Install only on confirmed
     absence. A failed initial or second check blocks setup. Match user Pi
     fields and standard project shapes. Stop at a failed step, retaining
     earlier changes. A rerun repairs the remaining step.
   - User Pi removal edits the file first, then removes the adapter as a
     required step. A missing Pi executable permits stale user file cleanup
     only. Project removal deduplicates by path, server map and folded server
     name across the catalog, including Claude Code and Pi. It needs no
     installed agent and never removes the global adapter. Selection,
     reporting and obsolete project marker cleanup belong to uninstall.
     File-only removals rely on persisted verification without a host
     rescan. Correct inherited Pi defects in native immediately:
     an absent adapter can exit 1 with “No matching package found for
     npm:pi-mcp-adapter”, and the post-removal composite scan accepts a
     still-listed adapter when the file entry is gone. Match that absence
     message and verify the adapter separately even after unchanged
     steps. A failed list without an adapter match cannot prove absence.
     User checks exclude Pi's trailing project package list and project
     warnings. A warning for a relevant scope cannot prove absence. Pair
     setup and removal probes in TypeScript with colored no-match output.
   - Compare both profiles and scopes with TypeScript factories and real
     handlers under isolated homes and stubs. Check ordered calls, file
     bytes, unchanged rows, stale scans, missing executables, adapter-only
     and file-only states, disabled and failed checks, failed second steps
     and reruns. Exercise both orders of Claude and Pi setup on the same
     project and a single removal. Verify installed state and document any
     inherited TypeScript verification gaps before correcting them in a
     paired change. Keep the existing Linux and Windows comparison entry
     points.

   **Keep configuration diagnostics private.** Fix the published CLI
   independently of native setup. JSON, JSONC, YAML and TOML parser
   messages can include input text. The parser boundary owns safe errors
   shared by validation and mutation. Return format and structured numeric
   position where available. Derive line and column from the JSONC
   offset. Omit location when absent, including unresolved aliases. Keep
   the path and recovery advice at the caller. Never interpolate parser
   messages or input values. Silence source-bearing YAML warnings during
   reads and edit verification with logLevel "error" on parseYaml,
   parseDocument and roundtrip parse, retaining rejection of bad input.
   Apply the same rule to the GitHits TOML loader used by auth status and
   to invalid storage values. Preserve read failures separately, without
   exposing file contents. Leave already generic Claude, host status and
   doctor syntax checks alone after verifying them.

   Compare synthetic sentinel inputs in isolated homes and projects across
   detection, staged setup and uninstall. Check stdout, stderr, text and
   supported JSON modes, exit codes, byte preservation and safe locations.
   Include direct setup and uninstall handlers and shared settings errors.
   Hermes supports user scope only. Codex project TOML and hosted user
   TOML are files, local user Codex uses a command. Exercise actual supported
   routes and both parsers for malformed or warning-producing documents,
   including collection keys and unresolved aliases. A failed local
   Codex check blocks changes without forwarding the host diagnostic.
   Direct agent command failures keep their existing diagnostics.
   Before cutover, match safe numeric locations in native setup wherever
   available. Separately correct native auth storage mode text and wire
   tests, TOML errors and config read failures in the native auth loader.

   **Pair Pi checks and removal in TypeScript.** Keep Pi list parsing in
   the agent definition, where the user or project scope is known. Pi
   lists user packages before the project section. A user operation
   ignores that section and project diagnostics. A matching package on
   stdout proves presence even if another scope failed. Without a match,
   a warning about a relevant scope or unsuccessful listing is inconclusive.
   Keep the existing successful plain and versioned output checks.

   An absent adapter can exit 1 with “No matching package found for
   npm:pi-mcp-adapter”. Recognize plain and colored output. A setup
   composite needs both parts, but successful removal requires neither
   part to remain. Recheck the resolved user adapter after completed
   composite removal even when both steps reported unchanged. The
   uninstall caller and comparison script must use one exported check
   that inspects the individual steps for anything remaining. Preserve
   completed rows on failure. Name a retained pi-mcp-adapter and tell
   the user to check pi list in the rendered failure. Keep the missing
   executable and project paths file-only. This assumes Pi is the only composite MCP host,
   verified against the catalog. A failed list check or a relevant settings
   warning prevents adapter changes. Remove a verified file entry and
   report the skipped adapter as a failure.

   Replace the comparison exceptions with exact agreement. Exercise the
   public uninstall flow including an already-absent adapter, a retained
   adapter, project-only packages, failed listings and global settings
   warnings. Render outcomes from an isolated home.

   Correct two command reporting defects in both hosts before wiring the
   executor into public setup. For Amazon Q, use one `--args` flag per
   launch argument in both hosts. The fixed arguments require no shell
   quoting and the displayed command is the command setup executes.
   Pass the displayed line through a stub in /bin/sh and compare the
   resulting arguments. Compare both hosts' change rows. For Codex removal,
   match the entire successful missing-server line on stdout for the
   requested GitHits entry. Report an unchanged step and an absent result.
   Preserve unrelated errors, names and wrong-scope Claude failures in
   both hosts. Exercise the exact response, compare rendered output and
   include a githits patch fragment.

   **Shared check failure recovery.** Both hosts should say what could
   not be checked before or after a setup or removal, and how to recover.
   Keep the detection, eligibility, disabled-entry and file edit policies.
   Local user Codex checks run outside the project. Its alternate hosted
   route reads TOML. Pi combines a package list and file. Other supported
   hosts use a file for their setup check. Keep the actual failed check
   from the original scan, alternate transport and verification. Detection
   and picker reasons use the same source. Keep statuses and eligibility
   unchanged. Never repeat a command just to diagnose it.

   - The check owns its source (resolved command or path) and safe parser
     location if available. Never echo parser input, command output or
     configuration values. Leave normal adapter execution errors intact.
     Use neutral wording for unclassified failures. A failed check may
     mean the command timed out or the output was unreadable.
   - The action owns the next step. Before changes, name the tool and
     diagnostic command or file, then show how to retry with scope,
     profile, guidance, JSON and uninstall options as applicable.
     After a change retain completed rows and give a direct check.
     Never imply success or no changes on partial completion. Show
     Codex's user check outside a project as `codex mcp get githits`.
     Keep `--json` internal because it can expose environment and header
     values. Use the existing Pi quoting for discovered executables.
     Include the Pi check between setup steps, naming the failed command
     or file, preserving completed rows and showing the scoped retry.
     Preserve Pi partial cleanup
     behavior, status, exit codes and approved special-case recovery.
   - Reuse the current staged native caller and TypeScript setup and
     removal flows. Preserve the same check source in the native removal
     executor for its future public caller. Compare isolated Pi list
     and file failures, local Codex, failed alternate TOML, file-backed
     checks, post-change failures, narrow text and staged JSON. Assert
     the masked Codex command and compare Pi and Codex detection reasons
     in text and JSON. Keep the
     existing parser and encoding safety tests. Include a CLI patch
     fragment and record the recovery contract in the setup output docs.

6. **Guidance lifecycle.** Keep target selection, explicit installation,
   verification and removal in native init guidance alongside detection.
   Public selection, opt-out, prompts and result formatting stay with the
   commands below. Reuse the canonical guidance data, packaged files and
   MCP marker renderer and verifier. Startup refresh still owns its more
   restrictive eligibility rules. Explicit setup can enroll or repair an
   existing copy without changing the automatic update policy.

   - Build an ordered list from the selected agents and their resolved
     profiles under home or project. Deduplicate by destination path in
     first-request order. Remote needs the MCP skill, local needs the
     entire catalog including references, direct CLI skills need only code
     and package. Apply instructions after skills, including the VS Code
     user header. Direct CLI skills skip blocks and historical cleanup.
   - Report one change per skill or instruction including unchanged
     targets. Stop installation at a failed step, retaining earlier
     changes. Recheck all active targets before removing historical Cline
     or Junie MCP copies. Continue independent cleanup after a failure.
     Removal and protection always include all four skills plus historical
     copies, regardless of profile. Exclude protected paths, count them,
     remove only known files (references first), prune only empty skill
     directories and retain independent changes and failures. Keep a
     symlink to an empty instruction file and its target intact.
   - Unlink a selected skill file or skill directory symlink itself,
     never its target. Inspect links without following them so bulk
     removal also unlinks dangling entries after their targets disappear.
     Test removal and reinstallation with a linked Kiro directory,
     including a Windows junction. Protect named and resolved destinations
     so removing a physical copy cannot break a retained agent. Never
     remove a verified active file through a historical parent folder
     alias. Detection ignores that alias too. Test Junie migration and
     Claude and Codex protection in both directions.
   - Share the existing atomic file transaction with configuration edits
     for writes, following valid links and refusing dangling links. Reject
     invalid UTF-8 on instruction checks and setup as in the paired file
     recovery change. Uninstall can establish absence without writing.
   - Edit the first complete marker pair. Insert directly before a lone
     marker without a separator, preserving the orphan on removal. An
     older installer could append after an orphan. With exactly three
     markers, prefer the last pair only if it contains a shipped block
     and the first pair does not. Check exact current text and shared
     SHA-256 digests of shipped historical blocks. Use this same choice
     for detection, setup and removal. Test the old three-marker shape
     and a full orphan install, rerun and uninstall. Use the file's
     line ending (LF for new files) and recognize LF and CRLF
     blocks on recheck. Keep the BOM, unrelated blank lines, Markdown
     hard breaks and final whitespace. Ignore a leading BOM for emptiness
     and VS Code user header checks. Remove the generated header only
     from an otherwise empty file. Remove the block's own closing line
     ending. Assume one preceding blank line is the setup separator only
     at EOF or when followed by a blank line. Keep it when followed by
     text or a lone marker. A prior missing final newline cannot be
     inferred on removal.
   - Compare ordered results and whole-file bytes with TypeScript handlers
     under isolated homes and projects on both platforms. Cover mixed
     shared roots and protected paths, local and remote profiles, direct
     skills, changed or missing references, repeated repair and removal,
     stale and malformed markers, verification failure before migration,
     partial cleanup, BOM, CRLF and links where supported.
   - Deliver the shared data and native instruction check with the
     TypeScript preservation changes. Both hosts must already recognize
     CRLF and the shipped pair after an orphan during detection. Extend
     the same native locator to installation and removal when wiring
     native writes. Keep one TypeScript locator for detection,
     installation, absence checks and removal. Reuse the strict reads,
     link diagnostics and retry commands from file recovery. Check all
     missing skill destinations before writing the first pending file.
     Resolve writes through existing links. Report earlier file changes
     if a later write or unlink fails.
   - Use a shared guidance path check for detection, historical cleanup
     and selective uninstall. Protect intermediate links as well as final
     destinations. A valid linked directory with no owned files is a
     no-op. Remove a known reference inside a linked references directory
     without pruning the link or touching unrelated files. File operations
     stay in the filesystem service. Exercise user and project calls with
     fake homes, directory junctions on Windows, dangling link recovery
     in text and JSON, skipped guidance and repeated setup and uninstall.
     Compare the same files and result rows directly against native.
   - Scope dangling link messages to the unchanged skill file. For direct
     CLI skills retry interactive init with the same project and skip-login
     choices, never an MCP installation command. Cover the full retry in
     the CLI skills tests. Include dangling skill links in the project
     uninstall availability check. A regular file in place of a parent
     folder means the skill is absent on removal.
   - Run Bun byte fixtures for a lone marker through setup, rerun and
     uninstall, recovery of a shipped last pair among three markers,
     first-pair ownership otherwise, BOM, CRLF readback without rewriting,
     Markdown hard breaks, final whitespace and text below a block.
     Update the CLI commands and expanded agent support documentation
     for the directory link policy. Add a CLI patch fragment.
7. **Staged installation.** Stack on the native guidance executor. Match
   `runInstallAgentsMode` in the TypeScript CLI built from this PR's base.
   Recheck after each parent merges. Leave TypeScript unchanged here.
   - Share the ordered catalog scan with detection. Retain each host's
     availability, state and resolved profile for installation. Trim and
     deduplicate comma-separated IDs in request order. Reject the entire
     selection before writing on empty, unknown, unsupported-project or
     undetected IDs in that order. Match detected-ID grouping and stderr.
     If a broken directory link hid a requested agent, identify the link
     and missing target. Preserve the retry flags and valid selection.
   - In the host's init module, execute selected automatic targets in order
     through the existing MCP plans. Preserve disabled and failed-probe
     refusals, scoped retries, unchanged descriptions, ordered partial
     changes and verification failures. Append manual directory handoffs.
     Unless opted out, run one deduplicated guidance plan for selected
     automatic agents, including already configured and failed ones. Use
     the scan's resolved profiles, not a new scan or global default.
   - Derive text and JSON from the same outcomes. Reuse detection's
     transport, manual, verification, command and terminal helpers. Keep
     human path shortening, wrapping, alignment and colors out of JSON.
     Preserve output streams, status codes, remote actions, guidance-only
     repairs, reload and verification instructions, and error recovery.
   - Staged setup never starts login. Even with `--skip-login`, check
     status lazily through native auth only for usable local MCP changes.
     Keep auth out of manual-only, all-hosted, no-op, guidance-only and
     entirely failed work. Preserve result output before surfacing a
     keychain read timeout. Keep the status-only interface in auth.
     Validate the selector locally and defer network settings to refresh.
     A usable environment override means authenticated. An invalid one
     returns `not_checked` with its reason and fix, without echoing the
     value or suggesting login. Otherwise use
     `session::resolve`, which can refresh and save a session. A resolved
     saved session means authenticated. Absence or an unsaved refresh
     means required. Other errors
     mean not checked. Test with fakes, including offline expiry, missing
     client registration and timeout.
   - **Paired staged sign-in and completion.** Build on the native
     installation and its isolated comparisons. The published CLI must
     choose sign-in from successful or already configured MCP outcomes.
     When any MCP change was requested, count only usable requested
     outcomes for the top-level sign-in status. Keep each usable hosted
     agent's next steps visible even if it was already configured and
     another agent failed. Keep exit 1 for partial failure. Retain the
     manual Claude Desktop action, omit its checkmarked install row.
     Apply both completion fixes to both hosts. Explicitly assert no
     Desktop success row and the presence of the directory action.
     When unchanged Cursor is usable and Cline fails, assert Cursor
     steps in text and JSON and scope the failure advice to failed
     targets so it does not contradict those steps.
   - Keep local sign-in inspection in the CLI auth dependencies. Reuse
     the lazy auth status dependencies and TokenManager refresh policy.
     Inject a status-only read for staged setup. The container owns
     client construction, TokenManager knows whether a refresh was saved
     and setup owns the choice of sign-in instructions. Avoid constructing
     the interactive login container for this local read. Leave general
     network requests and browser login unchanged.
     Check the environment selector locally, defer proxy and endpoint
     checks until a refresh. Return `not_checked` with the specific reason
     and no login command for blank or invalid header values. An absent
     or zero-length override uses the stored session. Never echo values.
     The CLI status reader checks the actual bearer header shape used
     by TypeScript. Test spaces, a leading or embedded newline, a
     trailing newline and unsupported characters. Node and Bun accept
     trailing line breaks, but reject one following the bearer prefix.
     Native trims surrounding ASCII whitespace before validation.
     Use the default TokenManager throw policy. An offline expired
     session or missing client registration means `not_checked`.
     Preserve keychain timeout after printing setup results.
   - Both hosts wrap completion prose at terminal width and place the
     verification command on its own line. Keep machine-readable commands
     lossless. Compare narrower terminals and redirected output, repeated
     installs, local and hosted partial outcomes, mixed scopes, manual
     actions, failed refresh persistence and malformed local settings.
     Remove interim sign-in adjustments in the comparison. Node replaces
     non-UTF-8 environment bytes before the CLI sees them, so retain the
     native encoding case. Keep the independent Pi transport case for
     the paired probe change. Update the setup output contract and add
     a CLI patch fragment. The native comparison verifies the assumption
     that a successful Cursor alongside a failed Cline should yield
     `managed_by_cursor` in both profiles. Explicit
     selectors and guidance choices survive retry and verification.
     An unsaved refresh means sign-in is required for a new process.
     In both hosts distinguish it from absence and include `--force`
     on both suggested login commands. A still-valid prior session
     otherwise makes plain login return early. Test with synthetic
     refresh and storage results. Update the CLI commands, setup output
     and Rust workspace guides. Render both hosts for copy review.
   - **Paired Pi transport preservation.** In TypeScript preserve mode,
     determine Pi's transport from the MCP file independently of the
     adapter. A missing adapter currently causes a working hosted entry
     to be replaced with stdio, including the project entry shared with
     Claude Code. The native scan already separates these checks.
     The scan owns profile selection. Check the adapter once per scan,
     before reading the file, and compare only the file against the
     alternate profile when needed. Retain the complete resolved setup
     for execution and combine readiness using existing precedence.
     A failed adapter check must still block setup without losing the
     file-selected profile. Keep explicit migration, scope-specific
     package checks, execution-time rechecks and uninstall unchanged.
     Assume Pi is the only composite host in the current catalog.
     Verify both scopes with absent, present and failed adapter checks,
     existing local and hosted entries, explicit selectors, disabled and
     invalid files. Check detection, staged text and JSON, terminal
     `--yes` with login skipped, a second install and the unchanged
     shared file with Claude Code selected in either order. Remove the
     explicit hosted substitution in the comparison harness and compare
     directly with native. Document the contract and add a CLI patch
     fragment.
   - **Paired hosted key repair.** Both hosts can choose local
     transport on file routes when only the server key case differs.
     In preserve mode, select hosted transport when one matching key
     differs only in case and its value equals the full hosted shape
     for that scope. Keep the public check noncanonical so detection
     requests setup and the normal file editor writes the canonical
     key. Do not treat a key repair as an installed connection.
     - The file classifier owns the distinction between an exact value
       and the broader equivalence allowed for canonical entries. Derive
       it during the existing parsed check using the catalog shape.
       Keep the distinction internal to alternate profile selection.
       Do not add a separate parser or a third file read.
     - Consider alternate file routes only when the default transport
       is local stdio. Cursor already repairs its hosted key in the
       local-first profile. Retain all four skills and verify a no-op
       rerun with guidance enabled. Cover both Pi scopes,
       Claude Code project setup, Amazon Q and Codex. Keep the Pi
       adapter check independent. Leave command-only targets, Claude
       Desktop, disabled or malformed entries, custom
       values, explicit migrations, verification and removal unchanged.
       In particular, Amazon Q entries with extra serialized default
       fields are not exact matches. Test that control separately.
     - Count matching JSON/JSONC source members before selecting a
       transport. Block repeated identical names in all setup modes
       and distinct case variants in preserve mode. Skip guidance for
       blocked hosts. Show the path, conflicting names and scoped retry.
       Group summaries by the catalog server key for the active scope.
     - Codex user scope probes the canonical name through its CLI.
       In preserve mode check TOML for duplicates even on a successful
       exact lookup. On a clean miss accept an exact hosted key repair.
       For a single valid, enabled alias needing local setup, Codex and
       Amazon Q replace the entry through the existing file editor and
       report its old key. Their exact-name adds can create a duplicate.
       Discard unrelated diagnostics from this extra file check. Never
       override a failing command probe. Have the stub read the current
       TOML so it sees the repaired key on rerun.
     - Compare isolated TypeScript and native detection, staged text,
       JSON, file bytes and a second run. Exercise JSON/JSONC, TOML
       and YAML, user and project routes, both Claude/Pi orders and
       the missing-name Codex fixture. Verify disabled, duplicate,
       custom, explicit local and remote controls, plus terminal
       TypeScript `--yes --skip-login`. Render before and after, update
       the durable setup contract and include a CLI patch fragment.
   - **Paired command-backed user key repair.** Immediately after the
     file routes, prevent Claude Code and Gemini user setup from adding
     a second server when an exact hosted value has a different key
     spelling. Accept exact `{type:"http",url}` and, for Gemini, the
     older `{httpUrl}`. Preserve hosted by default. Explicit local or
     remote replaces the old key with the requested transport. Apply
     the duplicate checks on the existing user probe. Block competing
     names even on migration because exact-name commands cannot combine
     them. Block a single differently capitalized key that lacks the
     exact hosted value before cleanup. Ask the user to rename it or
     remove it. Exclude these setup decisions from uninstall scans.
     Assume host commands address exact names. Verify this with stubs
     without relying on command exit alone.
     - Keep legacy cleanup, then recheck the original key and value.
       Remove the actual spelling with the host's user command and
       confirm absence before adding canonical `githits`. Never add a
       second server, even temporarily. Verify one canonical entry.
     - If add fails after removal, say the hosted entry was removed,
       show the exact command to restore it and give the scoped retry.
       Pin that retry to the selected transport (`--remote` for a
       preserved hosted entry). Run it without first restoring and
       check for one canonical entry in text and JSON in both hosts.
       Test failed removal, failed add, misleading already-exists
       responses, both Gemini forms, all profiles, custom homes, repeat
       setup and command order in both hosts. Render for audit, update
       the setup contract and include a CLI patch fragment.
   - **Staged sign-in configuration recovery (both hosts).** A successful
     local MCP install can reach a broken setting when checking saved
     sign-in. Both status adapters discard configuration errors and the
     report then suggests login, which would hit the same error.
     Keep the install result, exit status, reload and verification steps.
     Report `auth.required: null`, `status: not_checked` and the specific
     setting and correction in `auth.reason`, instructions and text.
     Omit both login commands and any suggestion to sign in for that
     local check. Keep independent hosted instructions in mixed results.
     - Reuse the sanitized diagnostics from the local auth path
       (`INVALID_ARGUMENT` from native staged status, TypeScript
       `ServiceUrlConfigError` and `AuthConfigError`). Audit their
       producers for safe messages and actionable fixes. Never pass on
       raw exceptions, setting values or server responses. Use the same
       report path as an invalid token override. Replace settings advice
       to repeat setup. Say to fix the setting, then check sign-in with
       `npx -y githits@latest auth status` on its own indented line.
       Include a next step even if the native connection or directory
       diagnostic cannot identify a specific setting. Preserve ordinary
       unknown failures, keychain timeout, missing and unsaved sessions.
     - Keep validation lazy. Only check the namespace and applicable
       local settings before refresh. No network checks for empty
       stores, fresh sessions or token overrides. Skip local status on
       hosted-only installs. The TypeScript token manager owns fallback
       to an unexpired bearer after proactive refresh. Keep ordinary
       request behavior but propagate configuration failures for saved
       sign-in status even then, as native already does. Preserve
       concurrent replacement sessions. No extra reads or retries.
       An invalid MCP URL usually selects an empty namespace. Even
       then, validate on the first network operation, never to decide
       whether to suggest login.
     - In TypeScript preserve service configuration errors through the
       expired-session refresh used by `auth status`. Otherwise it
       suggests forced login on a bad proxy where native identifies
       the setting. Keep ordinary offline failures unchanged. Check
       interactive setup, which also uses this policy and already
       propagates configuration errors. Reject a user name or password
       at MCP discovery before Fetch turns it into a generic network
       error. Match native recovery without echoing the URL.
     - Verify with isolated file stores, stub agents and synthetic
       sessions. Compare invalid environment, storage, settings, proxy
       and MCP URL in text and JSON, including expired and proactive
       refresh, a mixed install and no disclosure of sentinel values.
       Pin native Linux trust-store recovery where supported. Assume
       only typed configuration failures have a safe diagnostic.
       Exercise generic failure, no-refresh and override controls.
       Render both commands for audit, update the setup contract and add a CLI patch
       fragment. No browser, real credentials or live services.
   - Expose the install and JSON flags in native help, document the
     staged command in the Rust workspace guide and add a native-only
     changes fragment with no npm impact.
   - Extend the existing Python CLI comparison for redirected text and
     parsed JSON with independent isolated trees, file-backed empty auth
     stores, stub executables and no live services. Compare both scopes,
     validation and no writes, requested order, profile preservation and
     migration, Cursor, manual handoff, guidance flags, repeat and repair,
     mixed success, disabled and failed probes, failed verification,
     retry, and retained files. Check status, both streams, operation
     order per host and resulting bytes. Keep independent concurrent
     discovery probes unordered. Pin temporary differences from pending
     paired fixes to named cases and remove them at integration. Run on
     macOS locally and Linux and Windows via existing CI. Terminal prompts,
     browser login and uninstall remain separate delivery units.

8. **Terminal setup.** Deliver these three reviews in order.
   - **A. Terminal `--yes` end to end.** Enable `-y` and `--yes` only
     with terminal stdin and stdout. Keep the existing redirected refusal,
     mixed-stream handling, staged validation and plain interactive route
     until the guided flow is complete. Show the applicable flags in help.
     Use the staged catalog scan once in the chosen scope. Default to user,
     preserve existing transport, respect explicit migration and default
     to guidance unless disabled. Preserve unsupported and absent counts,
     manual handoffs, project notices and the no-tools and no-change exits.
     - Derive a terminal selection from the scan and guidance status.
       Keep MCP changes, guidance targets and unchanged reporting separate.
       Include disabled and failed checks as scoped failures for `--yes`.
       Skip conflicting guidance targets. Show the selected changes,
       replacements, transport and scope before login or writes.
     - Terminal setup owns selection and ordering. Share the existing
       install executor, guidance plan, verified outcomes, rows and
       transport summaries with staged setup. Do not call the staged
       command as a shortcut. It checks sign-in after changes and takes
       explicit IDs. Terminal setup signs in first, installs only selected
       changes and reports unchanged agents when there are no selectable
       targets. A manual Claude Desktop handoff counts as a selection.
       On a repeat with Desktop and an unchanged Cursor, show only the
       directory handoff as TypeScript does.
     - Only for actionable, unblocked local MCP changes without
       `--skip-login`, use the existing native session and browser login
       in auth with the callback port and browser choice. Keep credential
       handling there. Give setup a typed outcome for already signed in
       (including a valid environment token), newly signed in, failed
       but continue, and fatal errors. An expired session with a failed
       refresh or missing client goes on to browser sign-in. Service
       configuration errors and keychain read timeouts before login
       abort before agent writes. Invalid storage settings, ordinary
       login failures and a final save timeout after login warn and
       continue. Distinguish the stage of failure because error codes
       alone cannot separate these cases. Never launch a hosted login command
       in this path. Preserve manual instructions and the restart reminder
       after a command or file change, including partial success.
     - **TypeScript terminal sign-in after A.** Match native recovery
       for guided and `--yes` setup. Keep the existing sign-in eligibility,
       skip and fatal preflight rules. Share staged override validation
       in the container. Let init capture a failed refresh save from the
       token manager instead of printing the standalone warning. Add no
       token reads. Keep the lock and login rechecks. Refresh at most once
       per attempt. Carry typed outcomes for an unavailable
       keychain, expired callback and unsaved browser sign-in from storage
       and login. For these three and ordinary failures keep guided Retry,
       Continue and Cancel. Ordinary failures keep recovery before the
       prompt. For the three specific failures, show Next Steps only after
       Continue and discard recovery on successful retry. An invalid
       override or unsaved refresh
       goes straight to installation without retry or browser login.
       Preserve standalone login and staged output.
       - Show one warning in Sign in and one action in Next Steps, including
         mixed, failed and CLI skills installs. Never claim readiness on
         these paths. Give the override correction and status command,
         forced login after a failed save with the storage reason, and
         login with the original browser and port choices after expiry.
         For keychain reads show unlock, automation and plaintext choices,
         respecting shell overrides and the active settings path.
         Show CLI skills recovery under Next Steps after any reload
         reminder, without claiming MCP was configured. Give the OS
         reason for file errors without a Node error code or file path.
       - Test early and expired refresh with a real token manager and
         fake store and service. Check one exchange and one warning
         (standalone stderr only outside init). Exercise unavailable
         reads through migrating storage and expiry and save failures
         through the login flow. Verify injected outcomes, text at two widths,
         staged JSON, and isolated first and repeat PTY runs. Remove the
         invalid override comparison exception. In the failing Codex
         fixture verify each host reached one add and returned failure
         on each run, reporting only the command phases and detection
         outcome if the fixture missed the two-second probe deadline.
         Fail even if both hosts miss it. Render both hosts for review,
         including mixed and failed setup and TypeScript guided and
         CLI skills success and failure. Update the setup output contract
         and add a CLI patch fragment with no MCP package change.
     - **TypeScript terminal sign-in dependencies.** Setup can fail on
       unused search or source URLs before writing a local MCP entry.
       In `src/container.ts` give init its own composition from the same
       local dependencies and credential provider. Share the existing
       token lookup and missing-session metadata cleanup with direct CLI
       requests. Move the setup-only refresh policy and save warning
       options to the new factory and its tests. Skip
       the search and source factories. Keep direct requests validating
       both endpoints before token resolution and automatic sign-in.
       Preserve proxy, environment and MCP namespace checks for terminal
       sign-in and the existing bypass for skipped or hosted-only setup.
       Test each unused malformed URL independently in the container and
       built CLI with isolated home, synthetic override and repeated
       Cline setup. With file storage and each bad endpoint, check
       setup with an expired session missing its client returns no
       usable session and clears stale metadata without fetching. With
       a session due for refresh and a client present, direct requests
       must report each URL error without fetching or touching session
       files or metadata. Verify the MCP URL still matters, direct requests
       still reject invalid endpoints, and local MCP and staged setup
       keep their existing validation order. Update the configuration
       contract and add a CLI patch fragment.
     - **TypeScript failure count.** Terminal setup owns both the MCP
       tool count and the overall result. Count failed MCP outcomes only.
       Keep the guidance error row, exit 1 and the existing failure path
       for either error, including hosted sign-in steps and reload advice.
       Assume unchanged agents contribute no failures, as they are only
       reported. Leave staged results, CLI skills and uninstall unchanged.
       Test guidance alone, a failed host alone and both together. Remove
       the TypeScript-only line deletion from the first/repeat Cline PTY
       comparison and compare the unmodified output and exit status.
       Keep the existing setup output contract and add a CLI patch note.
     - Compare the built TypeScript CLI and release binary in isolated
       Unix PTYs at narrow and standard widths. Check stable text, streams,
       exit status, stub commands and file snapshots on first and repeat
       runs. Account for transient scan and installation progress separately.
       Cover both scopes, profiles and guidance flags, mixed local and remote,
       no tools, manual only, guidance repair, failed probes, disabled and
       conflicting entries, command failures and verification. Use
       `--skip-login` for local process fixtures and fake auth outcomes
       for login ordering, success, failed refresh, final save failure,
       unsaved rotation and callback options. Verify no mutations on
       service configuration or read timeout failures. Exercise synthetic
       token overrides and a manual-plus-unchanged rerun. Check ordinary
       login failure and invalid storage settings continuing. Malformed
       proxy or environment settings must not block `--skip-login` or
       hosted-only installs. No live
       credentials or sign-in. Keep Windows redirected checks. Update
       the native setup contract and add a native-only fragment.
   - **C. Hosted sign-in.** Prepare the native guided flow against
     `src/commands/init/host-auth{,-status}.ts`. Assume the caller supplies
     selected usable hosted connections in display order, including unchanged
     ones. Share that selection with terminal completion and deduplicate by
     agent. Keep failed installs, local routes and unselected hosts out.
     - Init owns host commands and status interpretation. GitHits OAuth
       does not own another application's browser flow or storage. Keep
       prompt input injected until B. Leave `--yes`, `--skip-login`,
       staged, detection and redirected paths free of hosted probes and
       login commands. No new flags. The Unix recheck uses `signal-hook`
       with default features disabled to distinguish a newly delivered
       SIGINT from a delayed notification of a handled interrupt.
     - Check Claude Code user scope unless managed, Codex, Kilo and
       OpenCode. Retain manual instructions for every unsupported host.
       Use the scanned command and existing bounded probe runner. Check
       advertised capabilities first (5 seconds), then status (10 seconds).
       Require both a list subcommand and named login support before
       invoking named auth list. Classify only the single expected server
       at the canonical endpoint with the host's scope and status evidence.
       Never print captured data or read a host credential file.
     - Use one temporary user-scope working directory, removing it only
       when empty. Keep the project working directory for project scope.
       Release the temporary directory from recursive cleanup before
       use, then use nonrecursive removal. Resolve relative host homes
       and config paths against the original
       directory in the child environment only. Preserve Windows shims.
     - Show statuses, offer the overall choice and show each required
       command before individual consent. Run sequentially with inherited
       streams and preserve terminal modes with nix and winsafe. Detach
       the borrowed Windows stdin handle from its owning guard with
       `leak()` before taking the snapshot so cleanup never closes stdin.
       Tokio keeps its Ctrl-C handler installed. During command execution
       let the child decide cancellation by signal, exit 130 or Windows
       STATUS_CONTROL_C_EXIT. Do not
       replay a consumed interrupt. During recheck, race the probe against
       a new interrupt and cancel promptly. Use explicit cancelled input
       for either prompt. Cancellation stops the sequence, retains all
       unresolved instructions and still runs directory cleanup.
       Otherwise recheck even after failure. Only already confirmed hosts
       or successful commands followed by authenticated status lose their
       instructions. Optional failures leave setup success intact. Carry
       Claude's supported login command into unresolved instructions.
       Return remaining hosts, authenticated IDs and cancellation. When
       all hosted tools are confirmed and there are no local tools or
       setup failures, show Ready and the checked-tools sign-in message.
       Mixed completion still requires applicable local sign-in.
     - Exercise shared synthetic fixtures in both hosts. Check capability
       and status parsing, duplicate and noisy output, scope isolation,
       managed Claude, child environment, command order, skip, cancellation,
       failure and recheck, unresolved instructions and terminal restoration
       with stubs and isolated PTYs. Test interrupts during login and
       recheck, Windows stdin usability after snapshot and restore,
       all authenticated, mixed and unresolved completion. Preserve the
       existing public comparisons.
       Document the adapter contract. No live sign-in. B supplies the input
       implementation and the end-to-end interactive CLI comparison.
   - **Paired hosted sign-in correction.** The TypeScript host adapter
     must stop after a signal, exit 130 or Windows STATUS_CONTROL_C_EXIT
     (both signed and unsigned), leaving all unresolved instructions.
     Assume a host that handles Ctrl-C and exits with an ordinary failure
     still needs a recheck. During that post-login probe only, the host
     adapter handles a new SIGINT, passing an optional AbortSignal through
     ExecService to the subprocess. Always restore the listener and clean
     up an empty isolated directory. Test cancellation, cleanup and listener
     restoration after interruption and normal completion. Update the
     setup output contract for rechecks and the Windows exit status.
     Keep per-command consent. Share the 34 status
     fixtures with TypeScript tests. Match the native incomplete sign-in
     message and use the existing npm-confirmation-free sign-in commands
     in setup, including local recovery in both hosts. Keep setup retries
     and standalone login unchanged. Remove the interim TypeScript login
     substitution from paired terminal comparisons. Test missing consent,
     cancellation, partial sign-in and local recovery. Add a CLI patch note.
   - **B1. Shared terminal prompts.** Add a crate-private `prompt` module
     beside `terminal`. Setup and removal share editing, navigation and
     rendering. Each caller owns questions, defaults, eligibility, scope,
     consent, cancellation messages and exit codes. Leave dispatch,
     redirected streams and `--yes` unchanged in this increment. Assume
     one active prompt. Both callers use the shared eligibility check in
     `terminal` for terminal stdin and stdout. Windows also needs a console
     input handle (GetConsoleMode) since MSYS pipes can pass IsTerminal
     but cannot deliver console input events. Otherwise use the existing
     non-interactive route. Keep the module internal until callers land.
     - Use `console` 0.16.8 with only `std`, the smallest measured release
       probe for the three controls. Use `Term::read_key_raw` to receive
       Ctrl-C as input even after Tokio has registered a signal listener.
       Run each prompt in `spawn_blocking` so update checks can progress
       on the single-thread runtime. On Unix, block SIGCHLD on the reading
       thread only and restore the old mask before returning to the pool.
       Otherwise a late child exit can interrupt the read and look like
       Ctrl-C. Keep SIGINT unmasked. Between key reads, keep Ctrl-C
       in key mode until the question closes. Restore cursor visibility and clear the active
       prompt on every return. Esc and EOF (including Ctrl-D) return
       `Ok(None)` and leave status 0. Ctrl-C returns `ErrorKind::Interrupted`
       so callers can finish cleanup before SIGINT on POSIX or exit 130
       on Windows. Keep both distinct from No or an empty selection.
       Propagate other I/O errors.
     - Select returns a single index. Multi-select returns checked indices
       in input order. Show disabled reasons, skip disabled rows and never
       include them in results. Support wrapped arrow and j/k navigation,
       Space to toggle, a for all or none and i to invert enabled rows.
       Confirm shows the default, accepts y/n and commits on Enter.
       Accept Enter alone for defaults. Assume a selectable option for
       selection prompts. Never turn a cancelled choice into consent.
     - Keep the question, current option, description and key hints visible
       as space permits. Wrap to display columns, scroll long lists and show
       the visible range. Use ASCII markers and respect NO_COLOR and the
       caller's color setting. Leave completed questions with a short answer
       indented two more spaces. Callers print any cancellation message.
     - Exercise key interpretation and narrow, tall and wide frames in unit
       tests, including Windows key variants, disabled rows, empty selection
       and cancellation. Drive a test-only child via Unix PTYs and Windows
       ConPTY in the existing binary test jobs. Check restoration, successful
       answers, Esc, Ctrl-C and a Unix child exiting during input. Check
       rejection of a Windows pipe. No production test flag or workflow
       change.
       Compare real TypeScript and native prompt renders in the PR and record
       dependency, release-size and Windows compile measurements there.
   - **B2. Guided setup.** Replace the unavailable-build branch in native
     `init` with the interactive setup flow. Follow the TypeScript command
     in `src/commands/init/init.ts` and the
     [setup output contract](../implementation/init-setup-output.md).
     Use the shared prompt controls. Keep the existing staged validation,
     redirected-stream instructions, bare MCP entry and terminal `--yes`
     path independent of keyboard input. Uninstall owns its own dispatch.
     - Gate questions with `terminal::can_prompt()` so redirected streams
       and unsupported Windows consoles get noninteractive instructions.
       Resolve the route before detection. Offer hosted MCP by default,
       local-first, CLI skills and exit. Respect explicit profile, project
       and guidance flags. Default scope to user. Reject CLI skills with
       `--no-guidance` before probing. Explain project files before review.
     - Keep MCP selection in `init::terminal`. Derive the choices and review
       from the same catalog-ordered scan used for installation. Unavailable
       tools stay hidden, unsupported or complete rows stay disabled,
       manual targets and missing guidance start checked, and blocked rows
       stay selectable but unchecked with their reason, omitting staged
       detection retry advice. Recalculate the
       selected guidance and verification targets after an opt-out.
       Show the directory action only if selected. Skip write confirmation
       for verification-only runs. Keep no tools, manual only, a declined
       confirmation and empty selection separate from a cancelled prompt.
     - Share the existing terminal review, local sign-in check, execution,
       late conflict guard, verification, summary and next steps with
       `--yes`. Only guided setup asks for consent to write and to start
       sign-in. Keep retry, continue and cancel decisions before writes.
       Auth owns session checks, browser policy and storage diagnostics.
       Retain specific corrections, including a keychain failure when login
       rechecks storage, without duplicating recovery advice.
     - After the summary, await the injected hosted sign-in chooser only
       in guided MCP setup without `--skip-login`. Keep the Unix recheck
       scoped to a new interrupt. Probe only eligible
       usable hosts. Require overall consent and a separate confirmation
       for each exact command. Keep completed writes and print outstanding
       steps on interruption. Preserve setup failure status.
     - Direct CLI skills use availability alone for agents with skill
       folders in scope. Review all files from the existing direct guidance
       plan before confirming a change, then offer local sign-in even on
       reruns. Install and verify the two CLI skills with their references
       through the guidance editor, preserving MCP files and other skills.
       Confirm installation and sign-in without claiming service readiness.
       Indent the login command two spaces deeper after a blank line and
       separate the reload reminder with a blank line.
     - The caller owns cancellation messages and exit status. Escape and
       EOF before writes leave tools unchanged and exit successfully.
       After writes, Escape, EOF and interrupts inside a host command
       or its recheck keep the setup result (0 or 1) and remaining steps.
       Ctrl-C at a GitHits prompt takes precedence over that result.
       Finish cleanup and the update notice, then use signal-hook's
       `emulate_default_handler(SIGINT)` for init on Unix. This preserves
       signal death even after a foreground login installed Tokio's handler.
       Windows returns 130. Leave research alone. Verify shell status 130
       and WIFSIGNALED before and after a login, both hosted questions
       after successful and failed setup, and ConPTY status on Windows.
     - Console restores the saved terminal mode during redraw. Disable
       ISIG, ICANON and ECHO on Unix and ENABLE_PROCESSED_INPUT on Windows
       before hiding the cursor. Preserve output flags. Restore the cursor
       before input mode on every return. Test Ctrl-C between key reads
       in an isolated PTY. Remove the ConPTY mode workaround, verify mode
       restoration and check whether echoed-key clearing is still needed.
       Keep confirmation
       parsing in the shared controls and reuse the whole-answer behavior.
     - Compare guided runs with the built TypeScript CLI in isolated
       pseudoterminals. Check choices, defaults, cancellation at each
       boundary, file trees, ordered stub calls, sign-in instructions and
       exits for both scopes, profile overrides, opt-outs, repeat runs,
       partial failures, recovery and direct skills. Compare the meaning
       of prompts and answers across renderers, including narrow windows
       and no color. Use injected auth outcomes and stub host commands
       only. Rerun prior comparisons including mixed streams and `--yes`.
       Remove the unused-module allowance on host_auth. Update the prompt,
       hosted sign-in and interrupt contracts in rust-workspace.md and
       init-setup-output.md. Add changes/native-guided-setup.added.md
       with no npm impact.
   - **Paired terminal corrections.** TypeScript still retries an invalid
     `GITHITS_AUTH_STORAGE` or `auth.storage` value and repeats the tool name when a
     failed check is skipped. Match guided native recovery, update both
     unattended paths for that setting, allow cancellation of the initial
     hosted sign-in checks without losing remaining instructions and align the configuration summary
     checkmark in both hosts. Keep the detection and installation JSON.
     Then combine the guidance targets and supporting instructions lines
     in the interactive and unattended review in both hosts.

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
Normalize temporary paths and terminal control noise. Compare safe parse
diagnostics, authored text, codes, paths, locations where available and
unchanged file bytes. Check narrow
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
Linux uses bundled Mozilla roots only when the platform has no usable roots
and no PEM override is active. Ignore empty directory entries, but treat an
empty certificate file setting as an override. Keep overrides authoritative and
never add bundled roots to a populated store.
See the [native TLS contract](../implementation/config.md#native-tls-trust).

### Isolated agent evals

The one-off agent eval harness runs the release-built Rust binary through
either local MCP or the isolated skills CLI shim. See
[native Rust comparisons](../../eval/agentic/README.md#native-rust-comparisons).

## Cutover (Phase 7 distribution)

Match the root help Research example (`githits research npm:express "How?"`)
and pass `bun run smoke:cli --mode unauthenticated --cli-bin target/release/githits`
without weakening the exact command inventory or the subsequent help checks.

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
without libdbus or a mounted CA bundle. Verify the empty-store case in stock
Ubuntu and the populated store in Alpine. Verify DNS, loopback API requests,
system TLS trust and PEM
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
   and only its executable (`bin/githits` or `bin/githits.exe`). Before public
   distribution include third-party license notices with the staged license,
   including the CDLA-Permissive-2.0 text for bundled Mozilla roots on Linux.
   Verify the notices in each unpacked platform package. Stage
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
  Only this pair on Windows x64 with Node 20.18.1 is informational, as
  specified in the [rehearsal contract](../implementation/release-process.md).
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
  Test direct POSIX SIGINT with piped stdin, direct SIGTERM with both
  stdin modes, and terminal Ctrl-C through npm. With terminal stdin the
  launcher waits for the child and never forwards SIGINT, even when sent
  only to its PID. Verify one delivery per key and no false cancellation
  during a subsequent status check. Test Windows console Ctrl-C where
  supported. Propagate child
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

After the rehearsal workflow, match native prompt Ctrl-C in TypeScript.
On POSIX, terminate by SIGINT (shell status 130) and compare the prompt
signal with the native result. Print no stack and leave no partial writes.
Keep ordinary decline and Ctrl-D at status 0.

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
