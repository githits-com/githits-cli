# Plan for MCP protocol compatibility and server-delivered GitHits guidance

## Outcome and sequence

People can connect on MCP `2026-07-28` while existing clients keep using
their current MCP protocol, endpoint, configuration, and tools. Once both
protocol generations pass client checks, compatible hosts can discover and load
the canonical GitHits skill directly from the server.

1. **Installed skill guidance (complete).** The filesystem and plugin skill
   carries the stable guide, with exact parity enforced by
   [the packaging test](../../src/skills-packaging.test.ts).
   [Maintainer contract](../implementation/plugin-packaging.md)
2. **Protocol compatibility (first PR).** Move the shared MCP package and local
   stdio CLI to SDK v2. Both protocol generations list and call the same tools.
   Compare Claude Code and Codex behavior with the current release path.
   The hosted repository adopts the released package and transport in a
   companion PR.
3. **Skills over MCP (follow-up PR).** Supporting clients discover and load the
   canonical skill on demand and skip `quick_start` once they have loaded it.
   Release the package and update the hosted deployment through the normal
   release process. Validate connector-only and mixed-origin installs.

## Verified baseline and ownership

- The CLI lockfile resolves `@modelcontextprotocol/sdk` 1.32.1. Its handshake
  supports `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`, and
  `2024-10-07`. Codex 0.173.0's legacy policy uses `2025-06-18`.
  [Lockfile](../../bun.lock)
  [Codex policy](https://github.com/openai/codex/blob/rust-v0.173.0/codex-rs/rmcp-client/src/protocol_mode.rs)
- SDK v2 provides dual-era entry points for Streamable HTTP and stdio. An
  isolated SDK 2.4.0 fixture listed a tool on all five older revisions and
  `2026-07-28` over HTTP. It listed and invoked a tool on `2025-06-18` and
  `2026-07-28` over stdio. This is SDK evidence. GitHits and real-host validation
  belong to the implementation PRs.
  [SDK migration guide](https://ts.sdk.modelcontextprotocol.io/v2/migration/support-2026-07-28)
- `@githits/mcp` owns the shared server factory, catalog, and wire behavior. The
  CLI owns stdio launch and teardown. The hosted repository owns HTTP, OAuth,
  session attribution, and deployment. Its SDK transport is stateless, and its
  wrapper separately issues and validates an `Mcp-Session-Id` for legacy client
  attribution. Preserve that contract on legacy requests and derive modern
  attribution from request metadata under the existing auth boundary.
  [Shared factory](../../packages/mcp/src/mcp/server.ts)
  [CLI entry](../../src/commands/mcp.ts)
  [Hosted transport snapshot](https://github.com/githits-com/githits-remote-mcp/blob/ca116f6924a9617b8d475f386cd5f8c568ddb1a6/src/mcp/transport.ts)
- [`buildMcpQuickStart()`](../../packages/mcp/src/mcp/instructions.ts) owns the
  stable guide. [`skills/githits-mcp/SKILL.md`](../../skills/githits-mcp/SKILL.md)
  is the canonical distributable skill and already embeds that guide. Serve the
  same bytes. Host-specific experimental guidance stays in the local runtime
  appendix.

## First PR — dual-protocol tools

**Expected outcome.** Clients can list tools and complete the same GitHits
workflows using either lifecycle. Existing auth remediation, progress, and
`quick_start` behavior are preserved. This increment publishes no Skills
capability. It introduces no new endpoint, session store, or client setting.

**Dependencies and assumptions.** The installed-skill increment is complete.
The SDK provides both lifecycles on GitHits' existing transports. Real-client
evals need authenticated, isolated Claude Code, Codex, and GitHits sessions.
Use the repo's established auth handling and keep credential values out of
artifacts and logs. No open product decisions for the first PR.

**Implementation and deterministic evidence**

1. Migrate the shared server factory and SDK-facing types to
   `@modelcontextprotocol/server` 2.4.0 or later. Compare the actual catalog
   schema and annotations before and after the migration, including descriptions
   and optional values. Keep tool logic and service composition where they are.
   The exported factory and registration API expose the SDK's server type.
   Document the breaking package API change and record a pre-1.0 minor impact
   for `@githits/mcp`. Update
   [the package validator and packed-consumer check](../../scripts/validate-public-packages.ts)
   for the v2 imports and validate consumption from outside workspace aliases.
2. Use `serveStdio` in the CLI with the legacy path enabled. Preserve teardown,
   cancellation, progress, and client attribution. Modern requests carry
   client identity in the request envelope, while legacy clients send it at
   `initialize`. Test representative calls on both paths through the normal
   CLI start entry, using fake services. Cover the five older revision strings
   in handshake tests and `2026-07-28` through modern discovery.
3. Run the existing CLI and MCP smokes against source and the built CLI. Check
   tool listing and a representative call on both wire paths, including the
   auth-error envelope without credentials. Document the compatibility contract
   and add the applicable release fragment.
4. After the protocol PR merges and the package release is approved and
   published, update the hosted repository's dependency and adopt the SDK
   HTTP handler for modern requests. Preserve legacy initialization, auth,
   progress and attribution at the existing URL. Exercise both paths against
   the same Worker entry, including legacy session attribution and successful
   modern calls without a session header. Live-check Codex and Claude against
   the dev connector before requesting approval for production deployment.
   Recheck the transport on the hosted repo's current main when preparing its PR.

**Agent regression gate**

- Run paired descriptor-only `agent:e2e` cells for **Claude Code and Codex**
  using
  [Express router lookup](../../eval/agentic/workloads/express-router.md) and
  [package and advisory review](../../eval/agentic/workloads/package-overview-vulnerabilities.md).
  Hold each client's version, model, reasoning settings where applicable, prompt,
  tool catalog, and backend environment fixed. Use neutral prompts for
  discovery evidence. If baseline agents answer without calling GitHits,
  use the same explicit GitHits intent for all transport-comparison arms.
  Use one harness and its existing
  `--target-root` to compare the PR base on legacy MCP with the candidate on
  legacy MCP and on `2026-07-28`.
  [Eval commands and artifacts](../../eval/agentic/README.md#usage)
- Add an explicit legacy/modern selection to the isolated eval runner. It
  currently ignores Codex user config and does not forward the Claude protocol
  controls. Scope the selection to these evals and test the generated command
  and child environment. For Codex 0.173.0, disable `mcp_connection_sharing` on
  both arms to isolate protocol effects. Set `mcp_2026_07_28` off for legacy and
  on for modern, and set `CODEX_MCP_PROTOCOL_VERSION=2026-07-28` in the modern MCP
  child's launch config. For Claude, forward `MCP_SDK_GENERATION=v2` and set
  `MCP_PROTOCOL_NEGOTIATION=legacy` or `auto` for the respective arms.
  Installed Codex launch configuration continues to use the client's own
  negotiation policy. These overrides are for controlled comparison.
  [Codex stdio policy](https://github.com/openai/codex/blob/rust-v0.173.0/codex-rs/rmcp-client/src/protocol_mode.rs#L38-L51)
  [Claude MCP runtime](https://code.claude.com/docs/en/mcp#mcp-client-runtimes)
- Persist the requested mode and independently observed revision for every
  cell. Have the eval's stdio launch capture the successful legacy
  `initialize` revision or the modern version carried by successful tool
  requests. Both checkouts run their normal CLI entry behind this observation.
  Store only the revision and lifecycle. Keep protocol frames and credentials
  out of logs and artifacts. A cell passes only if its observed mode matches
  the requested arm.
- Require successful evidence calls, one `quick_start` before the first
  evidence call, zero CLI fallback or isolation violations, and a correct,
  source-grounded answer. Inspect `tool-calls.json`, `final.json`,
  `isolation-violations.json`, and `metrics.json`. Check the answers against
  the workload and source evidence independently of the model's confidence.
  Compare call counts and timing for unexpected changes. Record the observed
  protocol, results, and any reruns on the PR.

The local protocol and package contracts are documented in
[tool protocol negotiation](../implementation/tools.md#protocol-negotiation)
and the [MCP package migration guide](../../packages/mcp/README.md#mcp-typescript-sdk-v2).
The authenticated workload comparison remains open while the local GitHits
development credential is inaccessible. Hosted adoption remains separate.

## Follow-up PR — serve the canonical skill

**Expected outcome.** Supported hosts discover and load `githits-mcp` with
the connector alone. Ordinary tools and `quick_start` remain available
through both protocol generations. Filesystem/plugin installations continue
to provide the existing guidance.

**Dependencies and assumptions.** Dual-protocol support and both agent
regression checks precede this work. SEP-2640 is Final, its published
extension is Beta, and Claude Code 2.1.331 or later ships an eligible
interactive client. The SDK's single-file in-memory catalog returned exact
canonical bytes and the matching SHA-256 digest on both protocol revisions
in a local fixture. Claude Code requires `2026-07-28` for this extension.
[Extension specification](https://github.com/modelcontextprotocol/ext-skills/blob/main/specification/beta/skills.mdx)
[Claude Code Skills docs](https://code.claude.com/docs/en/mcp#use-skills-from-mcp-servers)

**Validation and rollout.** Bundle only the canonical skill bytes in
`@githits/mcp` and attach the SDK loader in the shared factory. Its directory
reads come from the catalog. Wire tests must match the installed file,
frontmatter, byte size, and digest. In an eligible interactive Claude Code
session with no installed GitHits skill, show a neutral GitHits workload
loading the MCP skill by origin, collecting evidence, and skipping
`quick_start`. The current `agent:e2e` Claude driver uses `claude -p`, which
does not load MCP skills. Repeat the client check on the dev connector and
with an installed same-name skill before production rollout. Adding more
served skills or dropping installed copies would need a separate decision.

**Open rollout questions.** Confirm which eligible Claude plan/model combination
will be used for the interactive test and how the host presents same-name
local and MCP skill origins. These questions do not block the protocol PR.

## Completion and cleanup

Reorient each increment against current main before implementation. Publish
each package and deploy to production through their existing approval gates.
Keep legacy support available throughout. Rollback uses the previous package
and transport release. No data migration is required. Move the durable
protocol and skill delivery contract to implementation docs, record validation
on the owning PR, and retire this plan when the last increment's review is clean.
