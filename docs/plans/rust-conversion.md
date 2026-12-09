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
| Smoke suites support `pkg_info` and `grep` subsets against a compiled CLI or a native binary. The CLI smoke can compare text, JSON and MCP between those launch targets. | [Rust workspace checks](../implementation/rust-workspace.md#local-checks) |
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
| The public API path is efficient enough for each tool | Package info and grep measured. Other tools remain unverified. | [Package-info timing](https://github.com/githits-com/githits-cli/pull/599), [batch timing](https://github.com/githits-com/githits-cli/pull/600) and the [spike report](https://github.com/githits-com/githits-cli/pull/603#issuecomment-7523496116). Measure each tool as it is ported. | Each tool port |
| The public API data covers every field each TypeScript tool shows | Known [public API gaps](#public-api-parity) for `pkg info` and `grep`; others unknown | Field contract table per tool | Each tool port |
| Porting rate and total effort | The spike measured the rate for package info and grep. The later tool mix still determines total effort. | [Spike report](https://github.com/githits-com/githits-cli/pull/603#issuecomment-7523496116) and each tool port | Each tool port |
| An external host can embed `githits-tools` without depending on the binary | Verified by the spike part 1 embedding test. | `crates/githits-tools/tests/embedding.rs` | Spike part 1 |
| The native binary and npm package must report one version from a single source | Version source undecided | Distribution design | Distribution (phase 6) |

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
- **Release fragments.** The Rust crates ship nothing before cutover and need
  no `changes/` fragments. Changes to published TypeScript surfaces still need
  them, per `changes/README.md`: for example spike part 1's success diagnostics
  line (CLI) and the smoke-test option on the `@githits/mcp/smoke-test` export.

## Phase map

| # | Phase | Outcome | Depends on |
| --- | --- | --- | --- |
| 1 | Spike part 1: workspace, library boundary, `pkg info` | `pkg info` works through the public API from the Rust CLI, its MCP server and an embedding test host; efficiency measured; Rust CI live | none |
| 2 | Spike part 2: `grep` and go/no-go | Rust `grep` with preparation works; measured porting rate, efficiency and public API gap list; go/no-go | 1 |
| 3 | Shared tool definitions | Tool names, descriptions, input schemas, annotations, and the stable guide have one authored source. Comparison covers the descriptors and output of every ported tool. | 2 (go) |
| 4 | Tool port | All tools ported in vertical slices, each matching TypeScript output; public API gaps closed; research progress decided | 3; public API additions |
| 5 | Host features | Login, refresh, logout, status, settings, doctor, update check, init and setup work in Rust | 3 |
| 6 | Distribution | npm package launches per-platform native binaries (macOS, Linux, Windows); release pipeline rehearsed without publishing | 4, 5 |
| 7 | Cutover | Short TypeScript freeze; the Rust release replaces the TypeScript CLI, expected as a major version; TypeScript CLI code removed | 6; public API generally available |
| 8 | Library consumers | `@githits/mcp` consumers can move to the Rust libraries. The authored tool contract moves before any `@githits/mcp` deprecation. | 7 |

Rust `pkg info` moves to the approved batch operation and selected evidence when
the public API deploys them. Both are Phase 4 dependencies for closing its gaps.

Cutover requires output that backs every Rust tool descriptor claim. Close the public API gaps or revise the shared descriptors before shipping.

### Public API parity

The public API parity plan owns the open gaps. Approved package-info additions
expose license provenance, skipped-release reasons, registry repository, advisory
history, recent changes and security coverage gaps behind selectors. The approved
`POST /v1/packages/batch` operation returns per-facet partial results. The
approved grep additions expose target resolutions, path warnings and indexing
estimates behind selectors. These fields remain gaps until deployment. A grep
missing-ref problem still lacks the typed recovery evidence documented in the
[client field contract](https://github.com/githits-com/githits-cli/pull/602).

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

**Outcome.** The stable MCP catalogue and quick-start guide have one authored
source. Editing the existing TypeScript definition or guide and regenerating
through the repository's existing asset command updates the Rust projection.
TypeScript public exports, validation, descriptor bytes, and guidance bytes
stay unchanged. The native stdio server advertises exactly its implemented
tools with TypeScript-identical descriptor data and serves the same static
guide through `quick_start`.

**Assumptions and dependencies.** TypeScript remains the behavioral authority.
The Phase 2 client and library are on main. The stable TypeScript catalogue
has 15 tools and the local experimental catalogue is empty. Source inspection
and an in-memory MCP probe matched the current stdio `tools/list` and
`quick_start` response bytes for the full TypeScript catalogue. The SDK
serializes the Zod input dialect, annotations, and composed description.
`cargo package -p githits-tools --list` currently sees crate-local files.
Public crate publishing and its workspace dependency versions remain Phase 6
decisions. Open product decisions for this phase are none.

**Ownership and paths.**

- `packages/mcp/src/tools/` owns tool names, descriptions, Zod schemas, and
  annotations. `packages/mcp/src/mcp/server.ts` owns session composition,
  including the prerequisite suffix, and `instructions.ts` owns the stable
  guide and posture option. These are the authored sources. The public
  `@githits/mcp` API reads them through its existing paths. It gains no
  import of a generated file or runtime filesystem dependency.
- A dev script, `scripts/generate-mcp-contract.ts`, writes the stable
  catalogue and guide to `crates/githits-tools/data/mcp-contract.json`. The
  real in-memory MCP adapter supplies the published input schemas and
  annotations, preserving field order, defaults, and required lists. The
  stable factories supply the callable descriptions, and the same projection
  carries the authored session prerequisite separately. The projection checks
  that composing those pieces reproduces the wire descriptions. The
  `quick_start` handler supplies the default guide, which also regenerates
  the public skill's body while retaining its frontmatter. Run the contract
  projection before plugin asset generation in `plugins:generate` and
  compare it byte-for-byte in the existing `plugins:check` CI step.
  Generating the crate-local asset from the real server avoids maintaining
  JSON Schema beside the exported Zod validators and lets Cargo build from the
  packaged crate without Bun or repository-relative includes.
- `githits-tools` embeds and parses the packaged JSON with the existing
  `serde_json` dependency. It exposes neutral descriptor lookup for Rust
  consumers and the stable guide. Preserve the existing `definitions()`
  callable subset and callable descriptions for embedding hosts. The native
  MCP host adds the session prerequisite only when publishing the
  descriptions of operational tools and registers `quick_start` separately.
  The native catalogue contains `quick_start`, `pkg_info` and `grep`. Data
  for later tools is available without advertising them. Remove the
  hard-coded Rust copies.
- Zod validation and refinements, dynamic TypeScript text composition, tool
  handlers, local experimental appendices and the option to omit the posture
  remain with their current owners. Rust's typed CLI inputs and request
  validation stay in Rust. Existing Rust constraints and the ordered schema
  error contract must still match TypeScript for the ported tools. In the
  existing `ci / Rust` suite, assert the generated schema's supported
  structure, property names, required fields, enums and bounds against what
  the two Rust inputs and their validation constants accept. This check is
  needed because descriptor equality can hold while Rust ignores a new
  TypeScript field or rejects a changed bound. Check capabilities stated in
  descriptions against native validation, including package registries and
  batch size and the native grep limits and defaults. Reject descriptor and
  annotation fields the native catalog cannot carry.
  Preserve
  the default absence of MCP initialize instructions and the legacy
  `buildMcpInstructions()` export. The source change leaves the published
  TypeScript runtime and skill bytes intact, so it needs no release fragment.

**Order.**

1. Generate the complete contract and the existing public skill body. Check
   that the source and Node-packed versions of TypeScript emit the same
   catalogue and guide bytes as the main baseline. Include all 15 stable
   definitions and preserve schema field order for validation diagnostics.
   Exclude the exact generated JSON path in `biome.json` so Biome formatting
   and the generator's byte check agree.
2. Load the contract in the crate, use the descriptors at existing Rust call
   sites, and serve the default guide from native stdio. Keep the ported-tool
   catalogue explicit so later tools become discoverable alongside their
   handlers. Existing Rust copies have drift, including `pkg_info` field
   text and the TypeScript session suffix. Rust advertises the corresponding
   TypeScript data once this lands.
3. Extend the existing `scripts/cli-smoke.ts` paired mode to compare a
   native `tools/list` result with the matching subset of the full
   TypeScript catalogue and to compare the default guide exactly. Compare the
   descriptor objects by name and preserve schema property order. Keep the
   existing `pkg_info` and `grep` response cases, run both against built
   TypeScript under Node and release Rust, and report only the existing
   allowlisted public API gaps. Add a credential-free registration check and
   exercise the authenticated paired cases in production and development.
4. Update the [Rust workspace guide](../implementation/rust-workspace.md) and
   [plugin packaging](../implementation/plugin-packaging.md) with the source,
   regeneration command and Rust callable subset. Update AGENTS.md's Plugin
   Asset Workflow and the repository's `githits-plugin-maintenance` skill.
   Document editing the authored TypeScript contract and running
   `bun run plugins:generate`, which also regenerates the exact skill body
   after its frontmatter. Name that command in the stale-contract check.
   Keep the exact skill-body and generated plugin checks in place.

**Overlap and delivery.** Ship one PR under the implementation budget. The
estimate is 100–150 lines for projection, asset wiring and skill-body sync,
80–120 for Rust loading and host registration, 80–150 for comparison, and
100–180 Rust lines removed. The generated catalogue is about 950 lines.
Tests and docs are separate. Prefer landing this move ahead of the grep
symbol metadata change [#543](https://github.com/githits-com/githits-cli/pull/543)
and selected-release license change [#592](https://github.com/githits-com/githits-cli/pull/592).
Both change descriptor fields or prose as well as behavior. They can then
regenerate the projection from their own changes. A changed input shape must
pass the Rust support assertions, with verified public API gaps recorded in
the field contract and dispositioned before the assertions change. If one
lands first, rebaseline against main and report any new Rust behavior gap
before adopting its descriptor. The init/setup branches touch adjacent
plugin guidance and share smoke files. Their changes leave the stable
descriptions and guide body intact. Rebase and keep their smoke cases and
setup guidance when they land.

**Acceptance.**

- A change to a TypeScript description reaches Rust through existing
  regeneration without a second authoring location. Stale artifacts fail
  `plugins:check`. Cargo lists the generated contract in the crate package
  and a clean Rust build works without Node or Bun.
- Existing TypeScript selection-sentence, first-80-character, exact
  skill-body, catalogue, public-package boundary, and plugin checks pass.
  Compare full TypeScript descriptor and guide bytes with main, including
  the public packed Node entry. The default skill and all plugin artifacts
  remain byte-identical.
- The native catalogue has exactly the implemented subset and its matching
  TypeScript descriptors, including all annotation values and schema text.
  An embedding host gets callable descriptions without the MCP session
  suffix. The native `quick_start` text and TypeScript guide match without
  credentials. The paired `pkg_info` and `grep` CLI and MCP output checks
  pass except the named public API gaps. Existing built and live CLI/MCP
  smoke suites pass.
- The Rust input support assertions fail on an added unhandled property, an
  unsupported schema node, or a numeric validation bound that diverges from
  the Rust implementation. The current two ported schemas have no known
  input-shape gaps.

## Phase 4: Tool port

**First slice outcome.** Rust `read` follows the exact package, repository,
and hosted-documentation locators returned by grep, using the public API and
the shared descriptor. TypeScript-compatible CLI and MCP text/JSON preserve
source identity and ranges. The native grep smoke can replay returned read
actions through the native host.

**Dependencies and unknowns.** Phase 3 provides the shared catalogue. The
public API has a read operation. Verify TypeScript field and selector
coverage, exact locator replay, and any needed API additions before detailing
this slice. No first-slice product decision is open. Later ordering and
research progress stay at outcome level until reorientation.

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
