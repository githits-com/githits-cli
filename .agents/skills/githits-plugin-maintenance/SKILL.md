---
name: githits-plugin-maintenance
description: >-
  Internal repository-maintenance skill for GitHits cross-host plugin and Agent
  Skill surfaces. Use only while working in the githits-cli repository when
  changing skills, agent guidance, plugin or marketplace manifests, Gemini or
  Cursor extensions, MCP transport metadata, root release metadata, plugin
  generation, or agent-facing installation and authentication behavior.
metadata:
  internal: true
---

# Maintain GitHits Plugin Surfaces

This is an internal, repository-only skill. Do not publish or package it with
the public skills under `skills/`.

Keep root skills and shared metadata canonical. Treat generated manifests and
host MCP files as reviewable build artifacts, not authoring locations.

## Workflow

1. Identify the canonical input that owns the requested behavior.
2. Read `docs/implementation/plugin-packaging.md` before changing packaging or
   transport behavior.
3. Edit canonical inputs only.
4. Edit stable MCP descriptions, schemas and annotations in the TypeScript
   tool factories. Edit the stable guide in `packages/mcp/src/mcp/instructions.ts`
   or its authored posture block. Edit the retrieval workflow shared by the
   guide and the CLI code skill only in `packages/mcp/src/mcp/workflow.ts`.
   Generation refreshes the crate-local Rust contract, the body after the YAML
   frontmatter in `skills/githits-mcp/SKILL.md`, and the workflow section of
   `skills/githits-code/SKILL.md`, which must stay byte-identical to the
   benchmarked skill. Change workflow text only with a paired benchmark run. `src/skills-packaging.test.ts` checks exact
   guide parity. Local runtime appendices stay in `buildLocalMcpQuickStart()`.
   Route behavior-dependent guide changes through the public Agent Skill
   lifecycle.
5. Run `bun run plugins:generate`.
6. Inspect every generated diff and confirm it follows from the canonical
   change.
7. Run `bun run plugins:check`.
8. Run targeted tests, then the required smoke or agent evaluations for the
   affected surface.

## Canonical Ownership

- Author public skill files under `skills/`. The generated MCP quick-start body follows the stable TypeScript guide.
- Author shared agent guidance in `AGENTS.md`; keep `CLAUDE.md` and `GEMINI.md`
  as symlinks to it.
- The TypeScript tool factories and `buildMcpQuickStart()` own the stable
  MCP contract. The exact public skill body and
  `crates/githits-tools/data/mcp-contract.json` are generated from them.
- Use `package.json` for root version, identity, and shared package metadata.
- Use `server.json` for registry transports and the hosted MCP endpoint.
- Use `scripts/generate-plugin-assets.ts` for host rendering and validation.

## Transport Contract

- Every plugin and extension package uses `https://mcp.githits.com`. Claude,
  Codex, Cursor, and VS Code/GitHub Copilot OpenPlugin share generated
  `.mcp.json`; Gemini uses `gemini-extension.json` with `httpUrl`; and
  Antigravity uses `mcp_config.json` with `serverUrl`.
- The hosted server lives in the separate `remote-mcp` repository and consumes
  released `@githits/mcp` for tool registration, descriptors, `quick_start`,
  and tool logic. Keep transport, request-scoped service composition,
  auth/session handling, deployment, and observability in `remote-mcp`; never
  reimplement package-owned MCP behavior there. Hosted descriptor changes take
  effect only after the package release is adopted and deployed by
  `remote-mcp`.
- Interactive `githits init` defaults to hosted MCP and the MCP skill. The
  local-first profile uses stdio where supported and hosted MCP for Cursor.
  Terminal `--yes` and staged reruns preserve canonical transport when no
  profile is selected. Explicit `--remote` or `--local` requests migration.
  Claude Desktop links to the directory
  and retains legacy local config for optional uninstall cleanup. Claude Code
  user setup reuses an enabled plugin serving hosted GitHits MCP and never
  removes plugins. Codex user setup reuses an enabled official GitHits plugin
  reported by Codex when there is no direct entry or blocking diagnostic.
  Leave account plugin installation and removal to the user. Project setup
  and explicit `--local` use direct MCP for Codex.
  Gemini setup retains legacy extension cleanup before adding
  the selected transport.
- `server.json` advertises both remote and version-pinned npm stdio transports.

Do not change another host's transport without an explicit product decision.

## Validation

Always run:

```bash
bun run plugins:generate
bun run plugins:check
bun test
```

Also run `bun run build` before signoff. Run the repository-required smoke suites
when MCP, CLI, packaging, auth, or shared agent behavior changes. Run targeted
`bun run agent:e2e` workloads when skills, instructions, descriptions, or
agent-facing behavior change.

## Guardrails

- Do not manually patch generated manifests to make a check pass.
- Do not add authored host-specific skill forks.
- Do not add Markdown plugin commands unless the command is an intentional,
  tested product surface.
- Stop if generated changes cannot be explained by canonical input changes.
