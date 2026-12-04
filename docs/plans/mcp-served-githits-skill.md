# Plan for server-delivered GitHits guidance

A GitHits connector should be enough for a supporting host to discover and load
our canonical skill. Existing agents can keep their installed skills or call
`quick_start`, and both MCP protocol generations retain the same tool catalog.
The plan covers the single `githits-mcp` skill. Additional skills or a change to
installed skill distribution require a separate product decision.

## Delivery sequence

1. **Installed guidance is complete.** The installed skill carries the stable
   guide with exact parity coverage. [Maintainer contract](../implementation/plugin-packaging.md)
2. **Local and shared protocol compatibility is complete.** The CLI and shared
   package support modern `2026-07-28` and older revisions. The merged PR
   records authenticated Claude Code and Codex comparisons.
   [Protocol contract](../implementation/tools.md#protocol-negotiation) ·
   [Package migration](../../packages/mcp/README.md#mcp-typescript-sdk-v2) ·
   [PR #586 and evals](https://github.com/githits-com/githits-cli/pull/586#issuecomment-7354390297)
3. **Serve the canonical skill locally (current PR).** A compatible Claude Code
   session using only the local connector can discover and load the guide.
   A regular setup with an installed skill uses a single copy of the guide.
   The shared package exports the same skill catalog for hosts to use.
4. **Hosted protocol compatibility is complete.** The production Worker serves
   both lifecycles at the existing endpoint.
   [Hosted protocol PR](https://github.com/githits-com/githits-remote-mcp/pull/122)
5. **Enable the skill on the hosted endpoint.** Eligible clients with only the
   hosted connector can discover and use the same skill.

## Verified baseline and ownership

- [`skills/githits-mcp/SKILL.md`](../../skills/githits-mcp/SKILL.md) owns the
  distributable bytes. [`buildMcpQuickStart()`](../../packages/mcp/src/mcp/instructions.ts)
  owns the stable guide that the file embeds, checked by the existing
  [packaging parity test](../../src/skills-packaging.test.ts). Both remain valid
  entry points. The local runtime appendix stays specific to `quick_start`.
- `@githits/mcp` owns the skill and the wire contract. The SDK's memory catalog
  accepts the canonical file, derives its manifest and resource URI, and
  serves it without runtime filesystem reads. A modern SDK 2.4.0 fixture
  round-tripped the exact bytes and SHA-256 through `skills/list`, `skills/get`,
  and `resources/read`. A scoped Markdown declaration type-checked, and a Bunup
  text-import probe ran the same load in Node.
  [Extension specification](https://modelcontextprotocol.io/extensions/skills/overview) ·
  [SDK Skills guide](https://github.com/modelcontextprotocol/typescript-sdk/blob/v2.4.0/skills/mcp-typescript-sdk-skills/SKILL.md)
- The CLI and hosted Worker own transport lifecycle and choose which connections
  advertise the extension. The [shared factories](../../packages/mcp/src/mcp/server.ts)
  are synchronous. The SDK separates asynchronous strict loading from
  synchronous attachment. Each transport can prepare the SDK extension before
  serving and attach it only to modern server instances.
- SEP-2640 is Final and the extension is Beta. Claude Code documents interactive
  support starting at 2.1.331 with `2026-07-28`, an eligible model and account,
  and feature flag fetching. Isolated Claude Code 2.1.335 is available for
  validation. Use its interactive terminal for Skills validation and the
  headless eval harness for tool regressions.
  [Claude Code Skills docs](https://code.claude.com/docs/en/mcp#use-skills-from-mcp-servers)

## Next PR · serve the canonical skill locally

**Outcome.** The modern local stdio connector offers one `githits-mcp` skill
whose resource matches the shipped file. A supported Claude Code client can
load it explicitly, follow it to evidence, and skip `quick_start` after loading.
The installed skill and existing bootstrap remain available. Automatic
selection on ordinary GitHits intent remains an open acceptance criterion.

**Dependencies and assumptions.** The protocol PR and its client comparisons
are complete. Use the existing SDK extension and packaging paths. Client
acceptance needs an eligible interactive session with GitHits access. The
wire fixture and an eligible interactive Claude Code session exercise the modern
protocol. Hosting and publishing remain a separate increment.

1. Export `loadGitHitsSkill()` from the public `@githits/mcp` server entry.
   Keep the skill module next to server registration and out of the tools-only
   entry. Import the canonical Markdown as text at build time and strict-load
   the SDK memory catalog. Return the SDK `SkillsExtension` so transports use
   its existing `attach` API. In [`src/commands/mcp.ts`](../../src/commands/mcp.ts),
   load it once as part of awaited CLI startup, before starting `serveStdio`.
   A load error then surfaces through the normal command error path. Use the
   era passed to the existing factory to attach only on modern connections,
   before the SDK connects the server. The catalog belongs to the transport
   lifetime and needs no package-global cache.
2. Verify the CLI through its normal stdio entry. Modern discovery advertises
   `io.modelcontextprotocol/skills`, `skills/list` returns exactly one entry,
   `skills/get` identifies the entry resource, and `resources/read` returns the
   canonical text at `skill://githits-mcp/SKILL.md`. Compare frontmatter, bytes,
   byte count and SHA-256 to the installed file. Prove discovery and the static
   resource work with unauthenticated services. Legacy initialization omits the
   extension. Both paths still list and call `quick_start` and a representative
   evidence tool with the existing result and auth behavior.
3. Build and validate the packed `@githits/mcp` from outside the repo and run
   the built CLI under Node. Add a declaration scoped to the canonical Markdown
   import and check TypeScript and Bunup declarations. Confirm the shipped
   declarations and JavaScript have no Markdown dependency and that reading
   the embedded skill requires no runtime filesystem access. Run the existing
   CLI and MCP source and built smoke scripts and the public package validator.
   Document skill delivery, client eligibility and protocol troubleshooting in
   the implementation docs and package README. Add a release fragment for the
   public API addition and the local CLI capability.
4. Use isolated interactive Claude Code with the connector as the only GitHits
   skill source. Confirm `/skills` displays the MCP origin and explicit
   `/githits:githits-mcp` loads it. In a fresh session, make an ordinary
   GitHits-intent request using
   [Express router lookup](../../eval/agentic/workloads/express-router.md).
   Verify whether the host chooses the MCP skill and gathers evidence without
   redundant bootstrap or CLI fallback. Plain GitHits intent still selected
   `quick_start` in the local comparison. Keep this gap visible before hosted
   rollout.

   Repeat on a normal `githits init` setup with the installed skill present,
   using the actual `npx` launch pointed at the packed candidate. Require one
   effective guide load regardless of origin. Record any origin conflict before
   shipping. Record the observed `/mcp` protocol, negotiation setting, startup
   time, skill origin, method names and answer on the PR. Compare startup from
   the same launch path on current release and candidate to identify any
   candidate regression. If Claude stays on legacy, check its documented
   discovery cooldown and use `MCP_PROTOCOL_NEGOTIATION=auto` to diagnose. Keep
   raw MCP frames and credentials out of evidence artifacts.
5. Use the existing isolated descriptor-only `agent:e2e` runner for the Express
   workload on Claude Code and Codex with the skill unloaded. Compare candidate
   legacy and modern runs with a fresh base arm via `--target-root` in the same
   session and with the same client, model, and backend. Verify the observed
   protocol, tool success, source-grounded answer, and isolation. Inspect tool
   calls, output, and timing for regressions.
   [Eval commands and artifacts](../../eval/agentic/README.md#usage)

6. Compare the canonical skill with Harbor's current Claude-directed
   `githits-code` candidate. Keep the candidate in a disposable build, adapt
   CLI examples to MCP schemas, and replace the package skill reference with
   the equivalent package tools. Hold the model, backend, tool catalog and
   workloads fixed. Separate plain-intent discovery from explicit activation
   so the content comparison only counts runs that loaded the assigned guide.
   Judge answer accuracy against source material, check citations, and compare
   tool calls and bootstrap use. Use the paired evidence to inform whether to
   revise the canonical skill before hosted activation.
   [Harbor Claude candidate](https://github.com/githits-com/githits-harbor-benchmark/blob/17298941a227fa6005a82af7355fd57778220a6e/skills/candidates/claude-directed-reuse-59/githits-code/SKILL.md)

## Hosted Skills activation and completion

Release the shared package through the normal approval gate. Use its loader
and attach the extension on the modern hosted path. The Worker retains the
existing OAuth, signed legacy attribution, and modern analytics estimates.
Verify an eligible signed-in Claude Code session against the dev connector,
first with just the connector and then alongside the same-name installed
skill. Check automatic selection and explicit activation. The host owns skill
origin selection and approval.
Before requesting production rollout, establish that a customer can identify
and load the connector skill with both origins present. Beta eligibility for
the dev connector and same-name behavior are still open. Resolve both with the
interactive check and bring back any product decision if an origin is hidden or
activation differs from the intended experience. The production connector is
listed in the Claude Directory, where the host scans each version before use.
After an approved deployment, verify scan clearance and first-use approval on
the actual Directory connector.
[GitHits listing status](../implementation/plugin-packaging.md#claude-directory-review-2026-11-05) ·
[Claude Code approval rules](https://code.claude.com/docs/en/mcp#use-skills-from-mcp-servers)

Use the existing release and deployment approval gates. Rollback restores the
prior package or Worker build. Keep the permanent compatibility and Skills
contract in implementation docs, record verification on the owning PR, and
remove this plan once the last increment's review is clean.
