# Rust Conversion of the GitHits CLI

## Status on 2026-12-29

**Keep npm on TypeScript for now.** At `a985c237` (0.50.0) Rust implements all
14 tools plus `quick_start`, the retained CLI commands and the local stdio
host. The [macOS parity audit](rust-parity-audit.md) compared both release
builds against production. Code, discovery, changelog and dependency tools
match apart from small error, rounding and input differences. The gap that
blocks cutover is package reports: `pkg vulns`, `pkg info` and verbose
`pkg upgrade-review`. Most missing evidence has no public API field yet. Some
text and JSON differences are native defects that can be fixed today.

### Recommended order of work

1. **Same-PR rule, from now on.** A change that adds or changes tool output
   lands in TypeScript and native in one PR, with one paired case. If the
   public API lacks a field, add the field first. TypeScript-only PRs carry
   bug fixes only. Without this rule each release reopens the gap: 0.50.0
   changed text that matched in the previous audit.
2. **Public API catch-up.** Add the fields under
   [Package reports](#package-reports) and deploy them to production.
   All are additive to v1.
3. **Native port.** Fix the [native defects](rust-parity-audit.md#native-defects)
   first, because they need no API change. Then select and render the new
   fields. Remove each smoke exception and the `disputed` rejection with the
   fix that closes it.
4. **Signing.** Set up macOS signing and notarization and Windows Authenticode,
   and measure keychain prompts under the signed identity.
5. **Candidate qualification on five targets.** Run the
   [candidate checks](#candidate-acceptance) on one packaged revision. Keep
   the TypeScript client available for comparison and rollback.
6. **Cutover in one major release.** Switch the npm entry point once, with no
   mixed or phased period.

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
and REST calls. Native tools exercise the public API
as an external customer would. Research and target resolution use experimental
routes. Local guidance needs no API call. The npm entry point stays on
TypeScript until cutover. [Standalone previews](../implementation/release-process.md#testing-a-native-preview)
have a separate publication procedure.

## Decisions

- Keep TypeScript as the behavior reference through cutover. Land new or
  changed tool output in both implementations in one PR; TypeScript-only PRs
  carry bug fixes. Keep both implementations on main so the same fixtures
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
| 4. [Tool port](#phase-4-tool-port) | All tools implemented. Report evidence, inputs and recovery still differ. | 3 and deployed API support |
| 5. [Host features](#phase-5-host-features) | Implemented. Close CLI compatibility gaps and qualify host behavior. | 3 |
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

| Surface | Remaining acceptance checks |
| --- | --- |
| `grep` and `list` | Page replay passed for both. Verify preparation error estimates and indexed alternatives on pending targets. Decide the public error detail contract for list's `apiCode` versus `graphqlCode`. |
| `read` | File continuation and a complete symbol matched. Exercise a truncated symbol, line bounds and replay of the emitted action. |
| `search` and `search_status` | Code pagination and unknown-reference recovery matched. Poll a retained active reference through completion with populated available refs. Verify missing-version alternatives survive. Reconcile the native signed 32-bit offset limit with the shared schema. |
| `code diff` | Package inventory and patch matched. Nonempty kernel.org and Googlesource inventories matched. Launchpad resolved on both hosts. Verify a nonempty Launchpad diff with two known commits. |
| `resolve_target` | Check secondary canonical keys when addresses differ. Preserve ranking and the existing narrow tolerance for score rounding. |
| `pkg_info` | License evidence is implemented. Decide how to handle native-only `licenseInfo.explanation` and missing archive reader revisions. Check unresolved expressions, pinned reads and a nonempty archive in a verbose ordered batch. Verify publisher recovery for releases without an eligible source ref even when advisory coverage is complete. |
| `pkg_deps` | Default and issue reports matched for Express again. Align [Packagist version handling](open-backlog.md#packagist-v-prefixed-versions) and check deeper graphs and importer coverage. |
| `pkg_changelog` | Exact and range samples matched. Retain strict comparisons for timeline, verbatim, classification and missing-version recovery. |
| `get_example` | The fixture passed. The public route still needs explanation support, language suggestions and progress. Keep explicit `--explain` rejection before generation until supported. |

Keep the [discovery comparisons](../implementation/rust-workspace.md#read)
strict for supported selectors, guidance, provenance, estimates, typed ref
alternatives, hit evidence, progress and replayable follow-up actions.

### Package reports

Use the [audit findings](rust-parity-audit.md#public-api-gaps) as regression
cases for both adapters. That table names the source field and the missing
public field for each gap. Preserve useful native fields when aligning the
shared JSON contract.

**Public API fields to add**, in order of user impact:

1. **Platform comparisons and upgrade details.** `profiles` on bundled upgrade
   candidates and `upgrade_path_details` beside `upgrade_paths`. Without them
   native reports an incomplete comparison where TypeScript names the upgrade
   that fixes every bundled advisory.
2. **Component coverage.** `component_coverage` rows on the single report
   summary, each batch assessment and each bundled upgrade candidate. Add
   `component`, `component_version`, `platform`, `progress`, `advisory_ids`,
   `undecided_advisory_ids` and `diverged_fix_boundary` to
   `PackageInfoCoverageGap`, and `undecided_outside_components_count` to the
   summary. Then apply the
   [TypeScript layout](../implementation/package-vulnerability-assessments.md).
3. **Package overview counts.** Severity and malware counts for affected
   advisories, and undecided and version-matched bundled counts, on
   `PackageInfoSecurity`.
4. **Disputed findings.** Finding `analysis`, the disagreement count and the
   `disputed` scope on package vulnerability reports. Cover unavailable
   analysis on one finding and a report with actual disputed rows.
5. **Bundled matches and origins.** Per-advisory matching files with their
   source and verified fixes, `distribution_origins`, `supporting_references`, and the
   component rows' `member_count` and `unchecked_vendor_patch_member_count`.
6. **Batch detail.** Component version, platform, uncertainty flags and
   advisory IDs on batch groups, and candidate versions and advisory outcomes
   on batch upgrade comparisons.
7. **Dates and ranges.** Occurrence dates and affected ranges, non-affecting
   package counts and calculation time for transitive reports. GitHub
   availability and observation time.

**Cut at the switch.** Cutover drops verbose data that no reader needs. Do not
add public API fields for the audit's
[accepted-change candidates](rust-parity-audit.md#accepted-change-candidates).
List the confirmed ones in the cutover release notes.

**Pagination.** Match [churn handling](../implementation/package-vulnerability-assessments.md)
across all advisory streams. Rust returns a retryable error on changed
pages. TypeScript restarts once and reports incomplete results from
the latest attempt if churn persists.

**Upgrade review.** Verify assessment status and reasons on direct and
transitive advisory changes and check the
[MCP client size limit](open-backlog.md#mcp-output-size-for-large-upgrade-reviews)
on large reports.

### Research

Loopback answer and follow-up checks passed. Verify deployed stream and
blocking display support, progress, thread continuation and recovery against
the [native contract](../implementation/research.md#native-cli-and-mcp).
Confirm the service deadline fits inside the client deadline. Both clients
need explicit confirmation of rollback before recommending a retry.
Keep isolated coverage for typed and untyped HTTP and stream timeouts,
admission refusal and lost responses. A client test cannot establish
production rollout.

### Native advisory lookup by ID

Both clients returned the GitHub project record and alias in the
[`githits vulns` comparison](rust-parity-audit.md#live-cases-and-findings).
Restore `advisoryResult.status` and matching recovery text for unknown IDs.
The public API answers an unknown ID with a `404 NOT_FOUND`, which already
means that no publisher record exists, so this needs no API change.
Add the mixed-ID case to paired smoke with compact and verbose text and
JSON, stderr, order and exit status.

## Phase 5: Host features

### CLI compatibility and Windows checks

- Preserve bare SemVer for scripts using `--version` or document a breaking
  change and update the launcher and preview expectations together.
  Align repeated boolean flags with Commander. Cover `--json --json` and
  `--verbose --verbose` without changing repeatable value options.
- Fix Windows usage matching for `resolve --help` and rerun the unmodified
  full suite there. It passes on macOS.
- Use platform path joins in the auth wire fixture and retain `SystemRoot`
  in isolated Windows networking tests. Bound stalled listeners. Recheck
  debug stack usage separately from release behavior.
- Windows redirected setup and removal matched on rerun. Keep the
  [setup and removal comparisons](../implementation/native-init.md#parity-checks)
  and session attribution checks on Windows and POSIX. Recheck probe
  deadlines under load and exercise guided setup, cancellation and
  credential recovery in a terminal.

### Error classification and paid request recovery

Check hosted MCP separately from the local clients. Compare public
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

- At the candidate SHA, require the full unauthenticated CLI suite and
  MCP registration to pass. Use `target/release/githits.exe` on Windows.

  ```sh
  bun run smoke:cli --mode unauthenticated --cli-bin target/release/githits
  bun run smoke:mcp --mode registration --cli-bin target/release/githits
  ```

- Repeat [paired comparisons](../implementation/rust-workspace.md#local-checks)
  with the built TypeScript baseline. Include the audit's negative cases
  and classify every remaining difference. Record per-tool response bytes,
  request time and end-to-end time under comparable load. Verify the
  production API routes, monitoring and recovery before switching defaults.
- Run the [unsigned rehearsal](../implementation/native-distribution.md)
  at the candidate SHA. Require evidence for all five targets. Compare
  compressed sizes and cold and warm npx time to MCP initialization against
  the TypeScript control on the same runner and registry. Attach the manifest,
  comparisons and platform gaps to the PR.
  In particular, verify Linux global and npx prompt EOF, clean output and
  absence of writes on both architectures with the packed checks.

### Signing and release

Sign and notarize macOS builds with Developer ID.
Keep the designated requirement stable across releases so upgrades
retain keychain trust. Measure the prompts on first access to Node-created
items and again on upgrade. Decide whether to explain first access or save
the item again under the Rust identity after consent. Arrange Authenticode
signing and timestamping on Windows. Use npm integrity and provenance on
Linux.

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

Keep ownership, embedding and release procedures in implementation docs.
Move deferred work to the [backlog](open-backlog.md) and retire this plan
when consumers can migrate.
