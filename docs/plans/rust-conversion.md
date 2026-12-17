# Rust Conversion of the GitHits CLI

## Problem and expected outcome

Rust hosts need to offer GitHits tools without maintaining their own copies
of the TypeScript definitions, execution logic and formatters. Replace the
published CLI and its local stdio server with a Rust host for the same
embeddable tools. Keep `npx githits@latest`, existing logins, configuration,
commands, flags, environment variables, text and JSON compatible. Retire the
legacy `docs` commands at cutover with [migration guidance](../implementation/unified-read.md).
Native also drops `code files`, `code read` and `code grep`. Use `list`, `read`
and `grep` respectively. Keep `code diff`. Exclude the three dropped commands
from native parity checks. They use ordinary unknown-command handling.

The published TypeScript CLI and `@githits/mcp` use service-specific GraphQL
and REST calls. Native tools exercise the [public API](https://api.githits.dev)
as an external customer would. Research and target resolution use experimental
routes. Local guidance needs no API call. The npm entry point stays on
TypeScript until cutover. [Standalone previews](../implementation/release-process.md#testing-a-native-preview)
have a separate publication procedure.

## Decisions

- Keep TypeScript as the behavior reference through cutover. Land behavior
  changes there first. Keep both implementations on main so the same fixtures
  expose drift. A separate branch or repository would separate those checks.
  Node bindings would add an FFI boundary while still requiring native packages.
- Keep evals, smoke runners and asset generation in TypeScript. Exercise the
  release executable as a black box. Combining other CLIs is out of scope.
- Let the public API ship independently. Add compatible fields to v1 and
  use v2 for reshaped contracts. Use the [Research stream and authored display](../implementation/research.md#native-cli-and-mcp)
  with the blocking route only on explicit stream unavailability.
- Plan for a major CLI release and confirm SemVer at cutover. Keep native-only
  changes under the [pending fragment policy](../implementation/release-process.md#package-impact-rules).
  Decide crate names and whether to publish to crates.io before distribution.

## Target architecture

A host registers neutral definitions from `githits-tools`, inspects the parsed
target and can delegate open-source requests with its own credentials.
The [workspace guide](../implementation/rust-workspace.md#embedding) defines
the public Rust interfaces and [shared MCP contract](../implementation/rust-workspace.md#shared-mcp-contract).

| Owner | Boundary |
| --- | --- |
| `githits-api` | Typed HTTPS requests, responses, errors, timeouts and diagnostics. The caller supplies the base URL and credential provider. |
| `githits-tools` | Plain descriptors and JSON Schema, validation, execution and shared text and JSON formatters with host-supplied width and color. |
| `githits` | CLI parsing, stdio, credentials, login, config, setup and update checks. Keep the `rmcp` adapter here until a second host needs it. |

Keep all crates Apache-2.0. Preserve the [auth boundary](../implementation/auth.md#rust-host-compatibility)
and [request diagnostics](../implementation/config.md#http-request-diagnostics).
Libraries must never discover local credentials or expose tokens in logs,
errors or debug output.

## Phase map

| Phase | Status and outcome | Depends on |
| --- | --- | --- |
| 1. Workspace | Done. Package info runs in the CLI, MCP and an embedding host. | None |
| 2. Feasibility | Done. Grep exercises preparation and continuation through the public API. | 1 |
| 3. Shared definitions | Done. One TypeScript source feeds the native descriptors and guide. | 2 |
| 4. [Tool port](#phase-4-tool-port) | Partly done. Close remaining API and output gaps. | 3 and deployed API support |
| 5. [Host features](#phase-5-host-features) | Partly done. Align terminal recovery and verify setup and removal. | 3 |
| 6. [Distribution prerequisites](#distribution-phase-6) | Done. Native credential, session, trust and eval checks exist. | Native auth and attribution |
| 7. [Cutover](#cutover-phase-7-distribution) | Open. Qualify the packaged candidate and switch npm to Rust. | 4–6 and generally available public API |
| 8. [Library consumers](#phase-8-library-consumers) | Open. Migrate consumers and retire the TypeScript implementation. | 7 and a replacement source for the tool contract |

## Assumptions and unknowns

- Tool coverage does not establish field parity or acceptable latency. For
  each tool without comparable evidence, record end-to-end time, request
  duration and response bytes against the built TypeScript baseline. Check
  compact, verbose and JSON wire selections for unnecessary data. Remaining
  effort depends on the gaps below and deployment dates.
- Use [paired smoke](../implementation/rust-workspace.md#local-checks) on
  identical inputs in both CLIs and both MCP servers. Compare descriptors,
  text, JSON, stderr and status. Normalize only volatile values. Classify
  differences as native defects or API gaps and remove exceptions as they
  close. Exercise the API client with small recorded development responses
  and inject the client at the tool interface. Add an OpenAPI contract check
  when a public reference document is available.
- Preserve [native stdio negotiation and cancellation](../implementation/rust-workspace.md#native-host-adapters),
  [local sign-in](../implementation/auth.md#interactive-automatic-sign-in),
  [Settings](../implementation/cli-commands.md#githits-settings),
  [Doctor](../implementation/cli-commands.md#githits-doctor) and the
  [npm update policy](../implementation/update-check.md#native-cli) when
  changing startup or packaging.
- Keep Rust checks alongside TypeScript on every PR unless measured CI
  delays justify path filtering. Verify availability monitoring for the
  public API before making it the default.
- Shared storage should carry existing sessions across the switch. The
  remaining uncertainty is macOS keychain consent under a signed identity.

## Phase 4: Tool port

### Public API parity

For each remaining gap, verify the deployed response, update the native
selection and projection, then compare the affected modes. A field in an API
design or an experimental endpoint alone cannot close a gap. Before shipping,
back every shared descriptor claim with output or revise the shared descriptor.

| Surface | Evidence still needed |
| --- | --- |
| `pkg info` | Check detailed license observations, single-lookup coverage gaps and advisory corpus checks. |
| `grep` | Check logical target resolutions, path warnings and indexing estimates. |
| `read` | Check symbol suggestions and explanations, release correspondence, continuation actions and structured indexing ref and timing on preparation failures. |
| `list` | Compare preparation failures for duration, package, versions and hint alongside the indexing ref. Never infer missing facts from prose. |
| `search` and `search_status` | Check missing-version alternatives across discovery. Completed searches can lose available refs on the same retained search reference. Verify restoration on both hosts. |
| `code diff` | Check whether errors after resolving both commits retain their identities. Verify release correspondence per side and support for Pub, Launchpad, kernel.org and Googlesource targets. |
| `pkg vulns` batch | `POST /v1/packages/vulnerabilities/batch` omits `results[].assessment.findings[].summary` and `fixed_in_versions`. Show the title and source-reported fixes in text and JSON when supplied. Verified package upgrades are a separate result. |
| `pkg vulns` | Match [pagination churn handling](../implementation/package-vulnerability-assessments.md) across all advisory streams. Native returns a retryable error on changed pages. TypeScript restarts once and reports incomplete results from the latest attempt if churn persists. Restore the CLI report command for direct advisories without publication links and for Related-only reports. Compare registry coverage, finding-level relationship, Related completeness, check entry indices, source modification timestamps and digests, per-artifact matches, installed versions, diverged fix boundaries and dependency metadata (publication dates, affected ranges, higher fixes and non-affecting counts) against the [native finding fields](../implementation/rust-workspace.md#embedding). |
| `pkg changelog` | Check exact statement selection, commits, generation state and standalone Pub timelines. Replace body comparison when the API supplies a body hash or exact selection. |
| `resolve_target` | The resolve response lacks a distinct replay locator and rejects the Pub filter. Compare fractional ranking scores when both producers supply the same precision. |
| `get_example` | Verify explanation support, language suggestions and live progress. Keep explicit `--explain` rejection before generation until supported. |

Keep the [discovery comparisons](../implementation/rust-workspace.md#read)
strict for supported selectors, guidance, provenance, estimates, typed ref
alternatives, hit evidence, progress and replayable follow-up actions.

**Package overview.** Complete the overview with the remaining selectors.
Compare CLI and MCP text at 80 and 40 columns and check the JSON evidence.

- Compare publisher statements, repository inspection and published archive
  evidence once the public API exposes them under `selected_version.license_info`.
- When GET package inspection supports `security.coverage_gaps`, move the
  batch-only selection to the shared overview fields. Verify four unresolved
  checks on `npm:next@13.5.0` against the batch result if still present.
- Derive **Records** and **Empty** coverage from corpus checks, including
  unchecked and untracked publishers. When an inspected release lacks an
  eligible public source ref, include the source-ref note and publisher
  recovery guidance.

**Bundled vulnerabilities.** Move the upstream commit from the compact
header to verbose text and retain it in JSON. Once the public API exposes
upstream release checks and candidate package comparisons, compare both
native hosts with the TypeScript CLI and MCP. Cover fixed releases, no fix
through the newest checked release and incomplete checks, including a known
fix with a coverage gap.

**Upgrade review.** Close the latest version, sampled changelog entries,
advisory assessment and Pub admission gaps. The aggregate response does not
expose `latestVersion` or `changelog.sampledEntries`. Do not substitute the
target version or a prefix of the full entry list. Preserve direct and transitive original publication links
in detailed text and JSON and the [shared lifecycle formatter](../implementation/rust-workspace.md#embedding)
for package info, vulnerability reports and upgrade reviews. Public aggregate
selectors supply range evidence, risk counts, stable text ranking and
migration guides. Compact batches request coverage without items. Detailed
text and JSON reuse the standalone changelog renderer and projection without
paging or a second request. See the [MCP client size limit](open-backlog.md#mcp-output-size-for-large-upgrade-reviews).

**Research.** Verify deployed stream and blocking display support, progress,
thread continuation and recovery against the [native contract](../implementation/research.md#native-cli-and-mcp).
Confirm the 240-second public service deadline fits inside the client
deadline and that
both the public API and direct `/ask` signal rollback explicitly. Check typed
and untyped HTTP and stream timeouts, admission refusal and lost responses
with isolated fixtures. A client test cannot establish production rollout.

### Native advisory lookup by ID

Once production supports both selectors, compare [`githits vulns`](../implementation/advisory-lookup.md#native-command)
against TypeScript for a GHSA with a project original, an alias and an unknown
ID. Check compact and verbose text and JSON, stderr, status and the exact
root help inventory.

## Phase 5: Host features

### Error classification and paid request recovery

Verify rollout separately from client implementation. Hosted MCP needs a
released `@githits/mcp` and a host dependency update. Compare deployed
behavior with [Research recovery](../implementation/research.md#timeouts-and-cancellation),
[example recovery](../implementation/rust-workspace.md#generated-examples),
[OAuth](../implementation/auth.md#token-lifecycle) and [Settings](../implementation/cli-commands.md#githits-settings).

## Distribution (Phase 6)

Use the existing [keyring checks](../implementation/rust-workspace.md#native-auth-storage),
[session attribution](../implementation/config.md#request-session-identifiers),
[system trust checks](../implementation/config.md#native-tls-trust) and
[isolated agent evals](../../eval/agentic/README.md#native-rust-comparisons)
to qualify the candidate.

## Cutover (Phase 7 distribution)

### Candidate acceptance

- At the candidate SHA, require the full unauthenticated CLI suite to pass.

  ```sh
  bun run smoke:cli --mode unauthenticated --cli-bin target/release/githits
  ```

- Run the [unsigned rehearsal](../implementation/native-distribution.md)
  at the candidate SHA. Require evidence for all five targets. Compare
  compressed sizes and cold and warm npx time to MCP initialization against
  the TypeScript control on the same runner and registry. Attach the manifest,
  comparisons and platform gaps to the PR.
- Compare POSIX prompt interruption directly across packed launch paths.
  Require SIGINT (shell status 130), no stack or partial writes, and status
  zero for ordinary decline and Ctrl-D. The rehearsal compares other process
  statuses separately.
- Include third-party notices in each platform package and verify them
  after unpacking, including CDLA-Permissive-2.0 for bundled Linux roots.

### Signing and release

Obtain an Apple Developer account for Developer ID signing and notarization.
Release candidates and 1.0.0 need a stable designated requirement so upgrades
retain keychain trust. Measure the prompts on first access to Node-created
items and again on upgrade. Decide whether to explain first access or save
the item again under the Rust identity after consent. Arrange Authenticode
signing and timestamping on Windows. Use npm integrity and provenance on
Linux. Obtain separate approvals for signing and publication.

Once the gates pass, freeze TypeScript changes briefly, repeat the paired
checks and switch the npm entry point in one release. Tell unsupported
users, including Intel Mac users, the exact last TypeScript version to pin.
Explain migration from `NODE_EXTRA_CA_CERTS` to [native TLS trust](../implementation/config.md#native-tls-trust)
and the [proxy changes](../implementation/config.md#native-proxy-settings),
including `ALL_PROXY` fallback and CIDR entries in `NO_PROXY`.

Before the switch, revert faulty changes on main through normal review.
After the switch, rollback requires publishing the previous TypeScript
build at a higher version. Retain a reproducible rollback build when
removing the TypeScript CLI.

## Phase 8: Library consumers

Choose the next authored source for the tool contract during cutover.
Move the definitions and guide before deprecating `@githits/mcp`. Verify
that consumers can register the same tools, route open-source requests
with host credentials and render matching results without the CLI crate.
Remove the TypeScript CLI after the switch while preserving package consumers.

## Completion and cleanup

Finish when consumers can migrate or the user moves the remaining work to
the backlog. Keep ownership, embedding and release procedures in implementation
docs. Move deferred work to the [backlog](open-backlog.md) and delete this
plan in the final increment's PR after review.
