# githits Agent Instructions

GitHits companion for the backend - provides MCP server and command-line tools for code example search.

We strive to produce high quality code that can easily be maintained. Focus is on long term development speed, not on quick wins.

This document contains the most important instructions that need to be kept always in context.

## General

- Use very concise output and neutral tone
- If unclear about anything or stuck, please stop and ask for clarification
- Always verify assumptions
- Don't jump into coding, plan and assess the impact first
- Read more detailed documentation when needed
- Remember your MCP tools and use them when needed

## Architecture

Philosophy: "Create architecture that is performant and easy to test"

- Focus on building structures that are performant and scalable
- Build architecture that is easy to test
- Isolate functionality into sensible small modules
- Follow single responsibility principle
- Prefer public helper modules to lots of private methods
- Use dependency injection for external services (REST client, etc.)
- Do not eagerly validate network/proxy/environment configuration while constructing command dependencies when the command has local-only or no-network paths. Defer validation until the first network operation and add regression tests for malformed env values on local paths.
- MCP annotations reflect user-visible state changes. `get_example` and `research` advertise `readOnlyHint: false` and `idempotentHint: false` because they consume credits and persist results or research-thread state. Retrieval tools remain read-only; internal caching alone does not make a retrieval tool a write. Set all four boolean hints explicitly on built-in tools and cover the classifications in catalog and wire smoke tests.
- For MCP/agent-facing tools, avoid coupled optional flags and default-true booleans. Design schemas for real agent calls, including empty strings, empty arrays, and explicit `false` values.
- For MCP tool discovery, treat the tool name plus the first description sentence as a standalone selection surface. A verified claude.ai deferred-tool catalog rendered at most 80 characters: a sentence longer than 79 characters appeared as its first 79 plus an ellipsis, while connector descriptions and MCP server instructions did not reach selection. Lead with the natural user question and the tool's distinct job, keep that sentence within 79 characters when it must render whole, and avoid internal periods (including abbreviations, version literals, and filenames) because the observed sentence boundary is otherwise ambiguous. Keep registry counts/lists, argument mechanics, and follow-up routing after it. Also keep the first 80 raw description characters useful for clients that expose a raw prefix. Do not rely on neighboring tools for context. Add first-sentence/first-80 contract tests and run descriptor-only agent evals for description changes.
- For GraphQL/API-backed tools, treat minimal data fetching as part of the tool contract. Before adding or changing selected fields, compare the query against every consumer (text, verbose, JSON, MCP, CLI, and internal callers), use conditional fields or separate queries for mode-specific data, and add tests that assert the wire variables/selections for compact and detailed modes.

See `docs/guidelines/ARCHITECTURAL_GUIDELINES.md` for detailed planning checklist and design principles.

## Tool output UX

Human-readable tool text is an optimized product surface, not raw field
serialization. Before editing it, inspect real output and preserve existing
strengths: lead with the outcome, group related evidence, remove repetition and
scaffolding, and retain stable follow-up locators, actions, and trust facts.
Wrap free prose to the caller's width, keep formatter-authored punctuation ASCII
while preserving backend Unicode, and never make color carry meaning. When CLI
and MCP need the same information, share one formatter per tool with color and
width as inputs; keep JSON lossless for machines. A complete data dump is not
good output merely because it is complete.

## Testing

Philosophy: "If it is not tested, it is likely broken"

**Critical Rules:**

- Use `bun test` for running tests
- Use `bun run smoke:mcp` and `bun run smoke:cli` when changing MCP tools, CLI commands, shared formatters, auth/error envelopes, or MCP/CLI parity behavior. These are live-capable local suites, not the normal unit suite; they must pass unauthenticated by validating auth handling, and provide deeper coverage when authenticated. After building, also run `bun run smoke:cli:built` and `bun run smoke:mcp:built` when changing smoke launch behavior or CI product validation; these secret-free modes execute `dist/cli.js` under Node.
- Use `bun run agent:e2e` when changing MCP instructions, tool descriptions, or agent-facing tool behavior. This is a human/agent-driven qualitative eval, not a deterministic CI gate. Pick targeted workloads from `eval/agentic/README.md`; run both Claude and Codex for broad instruction changes when practical. Inspect `tool-calls.json` and `final.json` for actual tool use and the neutral answer/confidence, `metrics.json` for derived token/cost/duration/tool-call metrics, and `isolation-violations.json` for trace-validation failures, not just harness pass/fail. Treat usefulness or quality as reportable only when a later grading stage provides it.
- Maintain smoke coverage when adding or changing user-facing tools/commands. Prefer structural UX assertions over brittle snapshots, and keep MCP `format: "json"` and CLI `--json` behavior aligned.
- When changing GraphQL/API selections, add regression tests for over-fetch controls (for example `@include` variables, body omission, field lists, or query builders) and live-smoke the affected CLI/MCP surfaces when authenticated access is available.
- Keep tests async and isolated
- Mock services at the interface level using factory functions
- Use mock factories from `test-helpers.ts` (e.g., `createMockGitHitsService()`, `createMockAuthService()`)
- Test behavior, not implementation - focus on inputs and outputs
- Test only one layer at a time - mock dependencies
- When tests simulate another platform, simulate that platform's path semantics too. Use `path.win32` for Windows paths and avoid mixed literals like `C:\\Users\\me/app`; mixed separators can make tests pass while real Windows logic is broken.

**Test Structure:**

```typescript
import { describe, expect, it, mock } from "bun:test";
import { createMockGitHitsService } from "./test-helpers.js";

describe("myTool", () => {
  it("does something", async () => {
    const mockService = createMockGitHitsService({
      /* overrides */
    });
    // test...
  });
});
```

See `docs/guidelines/TESTING.md` for comprehensive patterns.

### Testing against development services

When the user asks to test against dev, run the CLI or local stdio MCP with
`GITHITS_ENV=dev`. For example:

```bash
GITHITS_ENV=dev bun run src/cli.ts pkg info npm:express --json
GITHITS_ENV=dev bun run smoke:cli
GITHITS_ENV=dev bun run smoke:mcp
```

Each `GITHITS_MCP_URL`, `GITHITS_API_URL`, `GITHITS_CODE_NAV_URL`, or
`GITHITS_ACCOUNTS_URL` override wins over its preset. Check for inherited
overrides and remove unintended ones for the dev run. Dev uses a separate MCP
credential namespace; if authentication is required, use
`GITHITS_ENV=dev bun run src/cli.ts login`. Never print credentials.
Unset `GITHITS_ENV` or use `prod` for production defaults. This selector applies
to CLI/local MCP processes; an existing hosted MCP connection must be configured
to use `https://mcp-dev.githits.com` separately. Endpoint details and recovery
rules are in `docs/implementation/config.md`.

### Rust workspace

Run `cargo build --locked --workspace --release` for a release build.
Use `cargo fmt --all --check`, `cargo clippy --locked --workspace --all-targets -- -D warnings`,
`cargo nextest run --locked --workspace`, and `cargo deny --locked check`
to match CI. See `docs/implementation/rust-workspace.md` for crate ownership
and embedding.

## Development Workflow (Docs-driven)

- Proposals -> Plans -> Implementation -> Completion
- Keep docs updated as features evolve:
  - Implementation notes: `docs/implementation/`
  - Guidelines: `docs/guidelines/`
- Use test driven development whenever possible
- Document what and why with JSDoc comments

## Plugin Asset Workflow

- Root `skills/` and `AGENTS.md` are the only authored shared agent guidance. `CLAUDE.md` and `GEMINI.md` must remain symlinks to `AGENTS.md`.
- Use the repository-internal `githits-plugin-maintenance` skill when changing skills, agent guidance, plugin/marketplace/extension manifests, MCP transport metadata, root release metadata, generator behavior, or agent-facing setup/auth behavior. It must remain under `.agents/skills/` and must not be published with the public root `skills/` tree.
- Do not edit generated plugin assets directly. Change their canonical inputs, run `bun run plugins:generate`, inspect the diff, and run `bun run plugins:check`.
- Edit stable tool descriptions, input schemas and annotations in the TypeScript tool factories. Edit the stable guide through `packages/mcp/src/mcp/instructions.ts` and its authored posture block. Edit the retrieval workflow shared by the guide and `skills/githits-code/SKILL.md` only in `packages/mcp/src/mcp/workflow.ts`; each surface supplies its own tool spellings. Run `bun run plugins:generate` to refresh the Rust contract, the body after the frontmatter in `skills/githits-mcp/SKILL.md`, the workflow section of `skills/githits-code/SKILL.md` and the plugin copies. `src/skills-packaging.test.ts` checks exact guide parity. `buildLocalMcpQuickStart()` runtime appendices remain local. Behavior-dependent guide changes follow the public Agent Skill lifecycle.
- `server.json` owns the canonical plugin keyword list used by generated manifests; keep `package.json` aligned with it.
- All plugin and extension packages use hosted remote MCP. Interactive `githits init` defaults to hosted MCP and the MCP skill. The local-first profile retains stdio where supported and hosted MCP for Cursor. Explicit `--remote` or `--local` selects migration. Terminal `--yes` and staged setup preserve an existing canonical transport and use local-first for fresh targets when no profile is selected. Claude Desktop always links to the GitHits Claude directory. Init preserves legacy local config and uninstall can remove it. For Claude Code at user scope, init reuses an enabled plugin that serves hosted GitHits MCP (detected with `claude plugin list --json`) instead of adding a direct entry, and never removes plugins. For user-level Codex setup, reuse an enabled official GitHits plugin reported by Codex when no direct entry or file error takes precedence. Project setup and explicit `--local` use direct MCP. Never install, enable or remove account plugins. Gemini direct setup retains legacy extension cleanup before adding the requested user-scoped transport.

## TypeScript Essentials

### Quick Start

- Use `bun run dev` for development
- Use `bun test` for testing
- Use `bun run build` before committing

### Code Style

- Always add TypeScript types for function parameters and returns
- Prefer interfaces to type aliases for object shapes
- Use `const` assertions for literal types
- Prefer explicit types over inference for public APIs
- Use Zod for runtime validation

### Patterns

- **Dependency Injection**: Use factory functions that accept dependencies
- **Service Layer**: Abstract external calls behind service interfaces
- **Error Handling**: Use `withErrorHandling()` wrapper for consistent errors
- **Tool Pattern**: Follow `ToolDefinition` interface for MCP tools

## Workspace Boundaries

- Root `src/**` is still the published `githits` CLI implementation until the CLI package move completes. It owns Commander commands, local auth storage, browser login, init/setup flows, local stdio MCP startup, plugin/assistant packaging assets, and the diagnostics implementation/lifecycle (environment, process, and output destinations).
- `packages/core-internal` is private source. It owns transport-neutral service clients, service interfaces, shared request/header primitives, the host-supplied `ServiceDiagnostics` contract, neutral service errors, PKCE helpers, and `TokenProvider`. It must not discover diagnostics environment settings or own diagnostics process/output destinations. Never publish or leak `@githits/core-internal` into public artifacts.
- `packages/mcp` is the public `@githits/mcp` package. Its public tool/server API is `packages/mcp/src/index.ts`: transport-neutral MCP server creation, tool registration, descriptors, instructions, request-scoped service provider types, and MCP service types. Its public runtime/client API is `packages/mcp/src/client.ts`, exported as `@githits/mcp/client`, for remote MCP servers that need concrete service implementations, token/header/config helpers, and optional injected `ServiceDiagnostics`.
- The production hosted server at `https://mcp.githits.com` lives in the separate `remote-mcp` repository and consumes the published `@githits/mcp` package as the canonical implementation of tool registration, descriptors, `quick_start`, and tool logic. `remote-mcp` owns HTTP transport, request-scoped service composition, auth/session handling, deployment, and observability; do not duplicate package-owned MCP behavior there. A change in this repository reaches hosted clients only after `@githits/mcp` is released, `remote-mcp` updates that dependency, and the hosted server is deployed.
- `@githits/mcp/smoke-test` is a public validation helper entrypoint for remote MCP servers. It exports smoke assertions and `runMcpSmoke()` without depending on local CLI startup.
- `@githits/mcp/internal` is a workspace-only alias for root CLI transition helpers. External packages and the `remote-mcp` repository must never import it. If remote server work needs something internal, promote the smallest stable API through `@githits/mcp` instead.
- Public package artifacts for both root `githits` and `@githits/mcp` must not contain `@githits/core-internal`, `workspace:*`, `@githits/mcp/internal`, or private source aliases in JS, declarations, or manifests. The public-package validator also rejects static `fs`, `node:fs`, `fs/promises`, and `node:fs/promises` imports in core source and packed MCP artifacts, and rejects direct core `process.stderr`/`process.stdout` access. These checks cover statically resolved string-literal module edges; they do not claim browser compatibility.

## Release Boundaries

- Every notable user-, agent-, operator-, or public-API-visible change must add
  one independent `changes/<unique-name>.<category>.md` fragment with an
  explicit pending SemVer impact for every public artifact. Do not edit
  `CHANGELOG.md` outside release preparation. The fragment is the final public
  release note: write it for users, and correct any pending fragment your change
  makes wrong. Follow
  `docs/implementation/release-process.md` and `changes/README.md`.
- Treat dated, versioned changelog sections as immutable historical records. Change them only to correct blatant, demonstrable factual errors, and keep any correction minimal.
- `githits` and `@githits/mcp` have separate release flows. They may be bumped together when both surfaces changed, but CLI-only changes should not bump `@githits/mcp`.
- Root `githits` release versions must stay aligned with generated plugin/assistant manifests: `.plugin/plugin.json`, `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`, `.cursor-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `gemini-extension.json`, the portable/Antigravity `plugin.json`, `.antigravity-plugin/plugin.json`, and the Antigravity Marketplace `plugins/antigravity/plugin.json`. The versionless `mcp_config.json` must also be regenerated and checked.
- A root `githits` release also locks the Claude plugin's pinned CLI (`plugins/claude/package-lock.json`) from the release tarball. CI's `Build & Checks` fails on a stale lock and attaches the correct one to apply. See "Claude plugin lock" in `docs/implementation/release-process.md`.
- `@githits/mcp` release versions live in `packages/mcp/package.json` and should change only for MCP package API, tool behavior, MCP instructions, schemas, MCP auth/error behavior, or remote-server-facing public type changes.
- For coordinated CLI and MCP releases, keep the MCP minor aligned with the CLI minor for discoverability. The first MCP release for a CLI minor starts at `X.Y.0`; later MCP-package-visible changes in that CLI minor bump the MCP patch.
- A request to audit, prepare, create, cut, or release a version authorizes release preparation through opening the release PR and pushing preparation fixes to it, such as the CI-attached Claude plugin lock; it does not authorize merging, enabling auto-merge, tagging, or publishing. Merging requires separate, explicit human approval given after the release PR exists and identifying that PR. Earlier release requests do not count. Once preparation is complete, report the PR URL and check status, then stop and wait for that approval.
- Before merging a release PR, fetch main and reconcile any intervening changes and fragments. If reconciliation changes what ships or any release version, report the revised PR head and obtain fresh merge approval. Unrelated changes on main do not invalidate approval. After merge, verify the exact merge SHA passed `Main`. Obtain separate approval to push the applicable tags (`vX.Y.Z` for the CLI, `mcp-vX.Y.Z` for MCP), then separate approval to dispatch each publisher from its verified tag. Neither merging nor pushing a tag publishes a package. Follow `docs/implementation/release-process.md`.
- Release preparation groups applicable fragments into separate versioned
  sections for each released artifact and deletes the consumed files. While the
  native GitHits client has no public distribution, leave its native-only
  fragments pending with `none` for both npm packages. Use `skip-changelog` on
  native-only PRs to exclude them from generated npm release notes.
- Validate package behavior from outside root path aliases. Repo-local imports can hide package export-map or declaration problems.

### Common Pitfalls

- Not mocking services in tests
- Missing error handling in async operations
- Not updating `index.ts` exports when adding new modules

## Commit & PR Guidelines

### Commit Messages

Use [Conventional Commits](https://www.conventionalcommits.org/) format:

```
<type>: <description>

[optional body with context]
```

**Types:**

- `feat:` - New feature
- `fix:` - Bug fix
- `docs:` - Documentation only
- `refactor:` - Code change that neither fixes a bug nor adds a feature
- `test:` - Adding or updating tests
- `chore:` - Maintenance tasks (deps, build, etc.)

**Examples:**

```
feat: add search MCP tool

Implements code example search via GitHits backend REST API
with license filtering support.
```

```
fix: handle expired tokens in auth status
```

### Pull Requests

- Use descriptive PR titles (they appear in release notes)
- Add labels for categorization:
  - `feature` / `enhancement` - New features
  - `bug` / `fix` - Bug fixes
  - `documentation` - Docs changes
  - `maintenance` / `chore` - Maintenance
  - `skip-changelog` - Exclude from release notes

### Other Rules

- No single liners - include body with context
- Follow guidelines from `docs/guidelines/REVIEW_GUIDELINES.md`
- Do not amend commits or rebase unless asked specifically

## Project Structure

```
src/
  cli.ts              # root CLI entry point for published githits package
  container.ts        # root CLI dependency injection
  auth/               # OAuth PKCE utilities
  commands/           # CLI commands and local stdio MCP command
  services/           # CLI/local auth storage and service composition
  tools/              # root CLI/MCP parity tests only
packages/
  core-internal/      # private transport-neutral service/core source
  mcp/                # public @githits/mcp package source
  cli/                # private placeholder until CLI package move
docs/
  guidelines/         # Development guidelines
  implementation/     # Implementation documentation
```
