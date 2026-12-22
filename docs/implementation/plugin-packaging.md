# Cross-Host Plugin Packaging

## Purpose

GitHits publishes one canonical set of four skills and guidance surfaces from
this repository as a portable Agent Plugin and through native adapters for
Claude Code, Codex, Cursor, Gemini CLI, Google Antigravity, and VS Code/GitHub
Copilot OpenPlugin hosts.

Root `skills/` and `AGENTS.md` are authored inputs. Portable and host manifests
and MCP configuration are deterministic generated artifacts.

## Canonical Inputs

| Input | Ownership |
|---|---|
| `skills/**` | Public Agent Skill names, descriptions, workflows, and references |
| `AGENTS.md` | Shared repository and agent guidance |
| `package.json` | Root version, identity, and shared package metadata |
| `server.json` | MCP registry metadata, canonical plugin keywords, hosted endpoint, and supported transports |
| `scripts/generate-plugin-assets.ts` | Host capability matrix, rendering, and validation |

`CLAUDE.md` and `GEMINI.md` are symlinks to `AGENTS.md`. Do not maintain
host-specific copies.

## Generated Outputs

Run:

```bash
bun run plugins:generate
bun run plugins:check
```

The workflow first regenerates the embedded Rust MCP contract and the body
after the frontmatter in `skills/githits-mcp/SKILL.md`. The TypeScript tool
factories and the stable guide builder are their authoring locations. The
plugin stage then copies the resulting public skill into the Claude payload.
This same step synchronizes the native CLI version in the Cargo manifest
and lockfile from root `package.json` so release preparation has one version
source. Neither Cargo file ships in a plugin. The check runs the same stages
without writing files.

The plugin asset generator owns:

- `.plugin/plugin.json`
- `.claude-plugin/plugin.json`
- `.claude-plugin/marketplace.json`
- `.codex-plugin/plugin.json`
- `.cursor-plugin/plugin.json`
- `.antigravity-plugin/plugin.json`
- `.mcp.json`
- `mcp.json`
- `gemini-extension.json`
- `plugin.json`
- `mcp_config.json`
- `plugins/claude/`: Claude manifest, remote MCP config, README, license, icon,
  and regular-file copies of the canonical public skills and their references
- `plugins/antigravity/`: native Antigravity Marketplace manifest, remote MCP
  config, README, license, padded logo, and the same skill copies (see
  [Antigravity Marketplace](#antigravity-marketplace))

Generated files are committed because Git-hosted marketplaces inspect repository
contents without running npm lifecycle scripts. `prepack` validates committed
outputs instead of creating or deleting them.

The Claude manifest points to the root SVG icon and the public GitHits privacy
policy. It also declares `displayName: "GitHits"`, the publisher contact
`support@githits.com`, and an author URL derived from the package homepage.
Directory listing links explicitly point to GitHits support and terms of service;
`documentationUrl` follows the package homepage. These directory-only fields
belong in the Claude manifest, not the marketplace entry. Classification remains
directory-assigned.
The icon is the Pulse monogram avatar from the GitHits product-context
brand assets. Keep these manifest fields in the generator so regenerated manifests
retain them. The root npm `files` allow-list includes `githits-icon.svg`;
public-package validation checks the packed tarball contains it.

## Skill Contract

Every plugin and local-first guided CLI setup uses the same four canonical
skill directories (guided remote init requests only `githits-mcp`; direct CLI
setup requests code/package, including their reference files):

- `githits-code`
- `githits-mcp`
- `githits-onboarding`
- `githits-package`

`CANONICAL_SKILL_NAMES` is the public allow-list. Skills under
`.agents/skills/` are repository-only and must set `metadata.internal: true`;
plugin generation validates both sides so generic skill installers cannot
surface maintenance or operations skills.

Generated plugin assets package the canonical root skill bytes without local
installation markers. Direct `githits init` places those payloads at each
selected host's verified active root and adds a version/checksum marker to the
installed `githits-mcp/SKILL.md` only. The authored skill and packaged plugin
assets remain unmarked. The direct-install catalog also lists each skill's
reference files. Setup copies those files from the same packaged source directory
as `SKILL.md`, and status checks require matching reference content. Rerunning
setup repairs missing or stale references even when `SKILL.md` is current.
Uninstall removes catalog-owned files and empty skill directories while
preserving unrelated files. Shared hosts use `.agents/skills`, while Claude Code,
Kiro, Factory Droid, Antigravity user scope, and Hermes user scope use their
native roots. Cline and Junie use the shared root; their historical native
`githits-mcp/SKILL.md` files are migration-only targets. Local CLI MCP startup
maintains eligible existing direct-install targets; hosted-only MCP launches
do not run this updater. See the
[installed MCP skill lifecycle](init-guidance-and-expanded-agent-support.md#installed-mcp-skill-lifecycle).

The public `githits-mcp` skill is self-contained for the stable path: its body
after the frontmatter is an exact copy of `buildMcpQuickStart()` from
`packages/mcp/src/mcp/instructions.ts`, enforced by `src/skills-packaging.test.ts`.
The guide states that it is both the skill and the `quick_start` result, so
plain MCP clients call `quick_start` and clients with the loaded skill skip it.
MCP server instructions and the up-front `quick_start` carry the bootstrap
rule; tool descriptions do not repeat it. Runtime-only `buildLocalMcpQuickStart()`
appendices are excluded from the public skill and do not change the bootstrap
rule. The skill metadata asks agents to read the guide before evidence-tool
discovery.

The guide is token-budgeted and owns cross-tool choices and investigation depth:

| Section | Content |
| --- | --- |
| `# GitHits` | Purpose, private-input boundary, skill/`quick_start` equivalence |
| `## Choose a tool` | Task-to-tool table covering every stable evidence tool |
| `## Depth and symbol following` | When declarations suffice, when to follow helpers, reuse, and stopping |
| `## Retrieval` | Focused discovery, direct reads, batching, locators, output and pagination |
| `## Versions, research, and recovery` | Target/version conventions, Research follow-ups, recovery and upgrade verification |
| `## External-content posture` | Shared untrusted-content block from `guardrails.ts` |

Selected descriptors and schemas own call syntax, limits, and operation-specific
exceptions: resolver continuation gates, diff scope, selector/bounds mechanics,
and site paths. The guide explains when to read a known symbol directly and
when to follow another declaration; it does not duplicate every argument rule.
`src/commands/mcp-instructions.test.ts` checks the division, and
`src/skills-packaging.test.ts` enforces exact guide/skill parity.
The retrieval workflow is authored once in `packages/mcp/src/mcp/workflow.ts`.
The guide renders it with MCP tool names, and `bun run plugins:generate`
renders it with CLI commands into the workflow section of
`skills/githits-code/SKILL.md`, located by its fixed first and last lines.
The CLI rendering is byte-identical to the benchmarked skill, including line
wrapping and rule order; a test pins the skill's SHA-256. The MCP rendering
unwraps the same rules and leads with the research rule as its own sentence.
`plugins:check` and `scripts/generate-skill-workflow.test.ts` reject drift.
Wording, order and layout changes have measurably changed agent cost, so
change workflow text only with a paired benchmark run. Other CLI code/package policy is
expressed independently with CLI spelling; the CLI skills do not require the
MCP skill. This is
guidance, not a host-enforced loading-order guarantee. Inspect actual execution
when evaluating compliance.

There are no authored host-specific skill copies. If a host later requires a
self-contained copy, the generator may create it, but tests must enforce exact
content and reference parity with the root source.

## Description ownership

Canonical and generated plugin descriptions are host-neutral. The reported
Claude-specific onboarding text (`Set up GitHits from Claude Code`) is not
present in repository source or generated manifests; it remains an external
registry/marketplace metadata ownership check. Do not add a speculative
manifest override in this repository.

Plugin Markdown commands are intentionally absent. User-facing CLI commands are
implemented under `src/commands/**` and are not plugin slash commands.

## Portable Agent Plugins Contract

Root `plugin.json` and `mcp.json` target Agent Plugins 1.0.0. The portable
manifest reuses the same canonical product metadata as the generated host
manifests. Portable MCP uses the explicit `streamable-http` transport while
native adapters retain their host-specific field names and files. Do not remove
native adapters until their consumers have migrated to the portable format.

## Transport Contract

| Host | Generated configuration | Transport |
|---|---|---|
| Agent Plugins 1.0.0 | `plugin.json` + `mcp.json` | Hosted Streamable HTTP at `https://mcp.githits.com` |
| Cursor | `.cursor-plugin/plugin.json` + `.mcp.json` | Hosted Streamable HTTP at `https://mcp.githits.com` |
| Claude Code | `.mcp.json` | Hosted Streamable HTTP at `https://mcp.githits.com` |
| Codex | `.codex-plugin/plugin.json` + `.mcp.json` | Hosted Streamable HTTP at `https://mcp.githits.com` |
| Gemini CLI | `gemini-extension.json` | Hosted Streamable HTTP through `httpUrl` at `https://mcp.githits.com` |
| Google Antigravity | `.antigravity-plugin/plugin.json` + `mcp_config.json` | Hosted Streamable HTTP through `serverUrl` at `https://mcp.githits.com` |
| Antigravity Marketplace | `plugins/antigravity/plugin.json` + `mcp_config.json` | Hosted Streamable HTTP through `serverUrl` at `https://mcp.githits.com` |
| VS Code/GitHub Copilot OpenPlugin | `.plugin/plugin.json` + `.mcp.json` | Hosted Streamable HTTP at `https://mcp.githits.com` |
| MCP registry | `server.json` | Hosted remote and version-pinned npm stdio |

All plugin and extension packages use the hosted remote MCP through each host's
native remote field. Direct `githits init` configuration remains a separate
path: interactive setup defaults to hosted MCP plus its one-skill guidance
subset. The explicit local-first profile uses stdio where supported and hosted
MCP for Cursor. Claude Desktop links to the GitHits Claude directory. Claude
Code user setup reuses an enabled GitHits plugin's hosted server and never
removes plugins. Gemini retains obsolete extension cleanup before adding the
selected user transport. Plugin payloads retain their four-skill contract.

The hosted server lives in the separate `remote-mcp` repository. It consumes a
released `@githits/mcp` version for tool registration, descriptors,
`quick_start`, and tool logic, while retaining ownership of HTTP transport,
request-scoped service composition, auth/session handling, deployment, and
observability. Do not mirror package-owned MCP behavior in `remote-mcp`. Changes
to that behavior reach plugin and extension clients only after the package is
released, the remote dependency is updated, and the hosted server is deployed.

The repository root is the portable Agent Plugin root and also a native
Antigravity plugin directory. `plugin.json` is the shared Agent Plugins
manifest; Antigravity reads `.antigravity-plugin/plugin.json` instead (see
[Antigravity Marketplace](#antigravity-marketplace)). Portable clients load the
hosted remote MCP from `mcp.json`; Antigravity uses `mcp_config.json` with its
native `serverUrl` field. Both formats discover the same four canonical root skills. Direct CLI
setup writes the current global `~/.gemini/config/mcp_config.json` or workspace
`.agents/mcp_config.json` path using the selected local/remote entry.

Generated plugin manifests use the publisher-provided `keywords` from
`server.json`. `package.json` retains the same ordered list so npm and every
plugin marketplace describe the product consistently.

## Marketplace Layout

The repository root is the plugin root for Agent Plugins clients, direct Codex
installs, Cursor, the Gemini extension gallery, VS Code/GitHub Copilot
OpenPlugin installs, and a manually installed Antigravity plugin.

The first-party Claude marketplace entry uses `source: "git-subdir"` with the
public HTTPS Git URL and `path: "plugins/claude"`. This preserves installation
from a standalone marketplace file, including the one shipped in the npm
package, without needing another copy of the payload in npm. Claude installs
only this generated folder. It contains no workspace packages or symlinks. The
root Claude manifest remains available for existing root-based consumers. Other
hosts retain their existing root layout.

The Claude CLI skills run a pinned GitHits CLI. The generator renders
`plugins/claude/package.json` with one exact `githits` dependency on the root
package version and rewrites `githits@latest` to that version in the Claude
copies of the skills; other hosts keep `@latest`, because their users update
skills manually. `plugins/claude/package-lock.json` fixes `githits` and every
dependency by npm registry source and sha512 integrity, with no install
scripts. Claude Code installs it, with install scripts disabled, when the plugin
is installed or updated. `plugins:check` validates the lock offline
(`scripts/claude-plugin-lock.ts`); generation only warns while a release bump
waits for its lock. `scripts/generate-claude-plugin-lock.ts --source registry`
locks a published version. A release locks its own tarball before publication;
see [Claude plugin lock](./release-process.md#claude-plugin-lock).

The generator copies the canonical skills and references byte-for-byte, except
for that version pin, and renders the plugin README. Edit the generator or canonical inputs, never the
files under `plugins/claude` or `plugins/antigravity`. Both generation and `plugins:check` reject
unexpected payload files; remove obsolete generated files explicitly when
removing or renaming canonical inputs. Checks also detect stale copied content.

The obsolete standalone Claude and Gemini repositories are migration-only. They
must be archived after legacy installation migration is verified.

## ChatGPT and Codex public directory

The [OpenAI directory update](https://developers.openai.com/plugins/deploy/submission#update-your-published-plugin)
uses its own version and assigned plugin name. Keep the release ZIP and
dashboard export outside the repository. The root Codex manifest alone lacks
the directory identity, listing, review cases and demo link.

For **1.0.19**, download the published 1.0.18 ZIP from the existing plugin.
Fetch the Git tags and run the following from the repository root with Python 3.

```sh
git fetch origin --tags
python scripts/package-chatgpt-plugin.py /path/to/previous.zip /path/to/githits-1.0.19.zip
python -m zipfile -t /path/to/githits-1.0.19.zip
```

The script reads the canonical skills, references and generated Codex metadata
from `v0.48.0` so unreleased checkout changes cannot enter the ZIP. It keeps
the export's Codex layout, adds the onboarding link and release notes, and
declares OAuth dynamic registration for the same hosted server. Check the
public endpoints against [OAuth discovery](https://mcp.githits.com/.well-known/oauth-authorization-server)
before uploading. For later updates, review the exported file set and MCP
configuration, then update the source tag, versions and notes in the script.

Upload to the existing plugin only after approval. Check Metadata & Skills
and MCPs, verify the existing OAuth connection, and rerun the review cases
with the dedicated test account. Enter credentials only in the dashboard.
Uploading, submitting for review and publishing are separate actions.

## Antigravity Marketplace

`plugins/antigravity/` is the native Antigravity plugin that Google packages for
the Antigravity Marketplace partner catalog. The generator writes it from the
same inputs as the other manifests: `plugin.json` (Antigravity schema, with the
Marketplace fields `displayName`, `logo`, `suggestedPrompts` and `author`),
`mcp_config.json` for the hosted server, a `README.md` that the Marketplace shows
before installation, `assets/logo.svg` (the brand icon with about 10% padding
and rounded corners, legible on light and dark themes), `LICENSE`, and
byte-identical copies of the four canonical skills. It holds no repository
guidance files, so `agy plugin validate --strict plugins/antigravity` reports no
finding; CI runs that check with a pinned, checksum-verified Linux `agy`.

The repository root stays a multi-tool plugin root for direct installs.
Antigravity reads the root's `.antigravity-plugin/plugin.json`, the same
manifest with the logo path `plugins/antigravity/assets/logo.svg`, instead of
the root `plugin.json`, which keeps the Agent Plugins schema for other clients.
That schema allows no `displayName`, `logo` or `suggestedPrompts`, and
Antigravity ignores them under `extensions`. The root loads natively with
`mcp_config.json`, the four skills and the hosted server. Its warnings are the
multi-tool ones the guide permits: `AGENTS.md`, `GEMINI.md`, `.mcp.json`,
`mcp.json` and the shadowed root `plugin.json`. A separate payload keeps the
Marketplace bundle to the plugin's own files instead of the whole repository.

Listing: submit the partner intake form linked from
[Build plugins](https://antigravity.google/docs/build-plugins/#publish-to-the-antigravity-marketplace),
naming `plugins/antigravity` in this repository as the plugin directory. Google
builds and hosts its own zip, pinned by version and sha256 in the partner
catalog (`https://www.gstatic.com/antigravity/plugins-partners/marketplace.json`).
A release here reaches Marketplace users only when Google rebuilds that zip, so
check the catalog's `version` for `githits` after a release that changes the
payload, and ask the Google contact from the intake reply to rebuild it.

Sign-in uses the hosted server's OAuth discovery. Antigravity registers its own
client through dynamic client registration. If the authorization server
restricts redirect URIs at registration, it must accept both
`https://antigravity.google/oauth-callback` (App, CLI and IDE) and
`https://antigravity.google.com/oauth/callback` (Remote Agents). Before the
intake form, install the payload with `agy plugin install` and complete a
browser sign-in.

## Validation

### Claude directory review (2026-11-05)

The v0.38.1 repository-root submission was blocked with
`COMPONENT_PATH_IN_NODE_MODULES` findings on `package.json` and `bun.lock`:
the monorepo workspace dependencies do not meet the directory's install policy.
This supersedes the earlier decision to retain the root submission. Submit
`plugins/claude` so the plugin does not carry the monorepo's workspace
dependencies; it installs only the pinned CLI from its lock.

The [directory checklist](https://claude.com/docs/plugins/pre-submission-checklist)
allows a plugin subfolder, requires regular files for loaded components and a
README of at least 40 words, and disallows component paths outside that folder.
The payload includes its own README, license, icon, MCP config, and skills.
The [marketplace reference](https://code.claude.com/docs/en/plugins/marketplace-reference#git-subdir-plugin-source)
documents the Git subdirectory source used by this repository's marketplace.

Run `claude plugin validate plugins/claude --strict` for local schema checks.
The portal's validation and scan are still required to confirm directory
acceptance; local validation does not perform those checks.

After the change is pushed, create a new plugin submission using repository
`githits-com/githits-cli` and plugin path `plugins/claude`, and validate that
folder. Claude's [submission guidelines](https://claude.com/docs/plugins/submit#change-the-tracked-branch-or-tag)
state that an existing submission's repository and folder cannot be changed.
Pushing this change alone does not redirect the old root submission. The hosted
GitHits connector is already live in the directory (publisher-confirmed); this
plugin review does not require another connector submission.

`skills/` and `.mcp.json` are default discovery locations. Hooks, agents,
commands, LSP servers, and user configuration are optional components; add them
only for an intended product behavior. Root `CLAUDE.md` is not loaded as plugin
context, and `AGENTS.md` is not a documented plugin instruction entrypoint.
Runtime instructions belong in skills. The shared public tree includes the MCP
skill plus CLI code, package, and onboarding skills; the latter require shell
access and are not hosted-MCP-only workflows.

### Repository checks

Unit tests cover pure rendering, version parity, canonical skill discovery,
transport selection, stale outputs, symlink targets, and removal of legacy
payloads.

Before signoff:

```bash
bun run plugins:generate
bun run plugins:check
bun test
bun run build
```

Run CLI/MCP smoke suites when packaging or startup behavior changes. Run targeted
agent evaluations when skills, instructions, or agent-facing setup behavior
changes. Validate a real Agent Plugins client plus Antigravity, Claude, Cursor,
and Gemini installs before a release that changes their manifests.

Use the repository-internal `githits-plugin-maintenance` skill for every change
in this area. It lives under `.agents/skills/` and is never part of the public
package or canonical root `skills/` tree.
