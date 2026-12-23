# Agent Onboarding Skill

## Purpose

The `githits-onboarding` skill lets an agent guide a user from discovery to a usable GitHits setup with the current CLI surface. The skill orchestrates detection, MCP installation, sign-in/signup startup, verification, and recovery guidance.

The root `skills/` tree contains four canonical packaged skills:
`githits-code`, `githits-mcp`, `githits-onboarding`, and `githits-package`.
`githits-onboarding` is the workflow skill; all four are installed together by
guided `init`. Claude, Cursor, Gemini, and generic/Codex packaging expose the
same canonical content; host-specific onboarding forks are not supported.

## Current Flow

Hosted ChatGPT/plugin setup uses the host's connection and OAuth controls.
It does not run local detection, install a CLI, or change other agents. The
local workflow below applies only to requested coding-agent integrations.
Before invoking `npx`, explain that it downloads and executes the published
CLI and ensure the user's request or existing permission authorizes it.

GitHits setup is currently split across existing CLI commands:

- `npx -y githits@latest init --detect-agents --json` scans supported coding tools and reports MCP configuration state.
- `npx -y githits@latest init --install-agents <ids> --json` installs GitHits MCP configuration for selected tools.
- `npx -y githits@latest login` starts OAuth PKCE sign-in/signup, opens a browser when possible, waits for the local callback, exchanges the authorization code, and stores credentials through the existing auth storage layer.
- `npx -y githits@latest auth status` reports whether local auth is active, expired, missing, or provided by `GITHITS_API_TOKEN`.

Hosted connections use host-managed OAuth. Grok Build (Cursor) stays hosted even with `--local`. Setup migrates legacy stdio entries in `.cursor/mcp.json` to `https://mcp.githits.com`. Verify tool discovery in a new session. Desktop users sign in under Customize > MCPs. Terminal users check `grok inspect` for the active configuration before using `/mcps`. Legacy Cursor CLI users can check `agent mcp list` and `agent mcp list-tools GitHits` and sign in with `agent mcp login GitHits`.

The onboarding skill uses `npx -y githits@latest` for normal onboarding so new users get the latest published CLI behavior. Installed global `githits` binaries may be stale and are only used when the user explicitly asks to test a local, dev, or pinned CLI build. This may be slower or require network access, but the latest published onboarding behavior is the product requirement.

Claude detection checks for the user-scoped MCP entry installed by the CLI.
At user scope, outside explicit `--local`, an enabled plugin listed by
`claude plugin list --json` whose MCP server is `https://mcp.githits.com`
reports Claude Code as `already_configured` with a `reason` naming the plugin.
Init then adds no direct entry, runs no native Claude sign-in (the plugin's
server is authenticated in `/mcp`), and still applies requested guidance.
Init and uninstall never remove plugins or marketplaces. A failed or slow
probe falls back to direct setup. Otherwise, after approval, init replaces any
existing user-scoped GitHits MCP entry and adds the selected transport.

Claude's user entry is read from `$CLAUDE_CONFIG_DIR/.claude.json` when the
variable is non-empty or `~/.claude.json` otherwise. Inspection is limited to
the lowercase `mcpServers.githits` entry. The probe accepts JSON with comments
and trailing commas. An entry with `enabled: false` or `disabled: true` blocks
setup and remains removable through Claude's CLI. Malformed or unreadable
state blocks mutation. Verification rereads the file after mutation.

Pi can list packages from one scope even when it could not read the other.
User setup checks only user packages. Project setup can use a listed
adapter from either scope. A warning about project settings does not block
a user check. If the adapter is absent from the returned list and Pi could
not read a relevant scope, detection excludes Pi from installation suggestions
until the settings are readable. When the adapter is confirmed absent,
`pi --version` selects the built-in MCP client for Pi 0.99 and later. Older or
unknown versions use the adapter.

Gemini detection likewise checks for the user-scoped stdio MCP entry installed
by the CLI. Direct setup removes a legacy GitHits extension and any existing
user-scoped GitHits MCP entry before adding `npx -y githits@latest mcp start`.
Gemini extension installs remain a separate remote-MCP path.
User guidance follows the active `GEMINI_CLI_HOME` for both skills and
`GEMINI.md`. Project guidance stays in the project.

## User Experience Contract

The agent can safely handle:

- Checking auth state.
- Detecting supported coding tools.
- Asking which detected tools to configure.
- Showing and obtaining acknowledgment of the outbound-data install review before setup or authentication.
- Installing MCP configuration for approved tools.
- Starting login/signup.
- Verifying auth and MCP configuration.
- Reporting failures and restart requirements.

The agent must not claim that account creation is fully browserless. Current login uses browser OAuth, so the user may need to approve or create their account in a browser tab. The skill explicitly forbids asking users to paste passwords, OAuth codes, cookies, access tokens, refresh tokens, or API keys into chat.

## Simplified New-User Flow

The onboarding skill follows the user's selected integration and scope.
Sign-in alone does not authorize installing packages, configuring other agents,
or adding guidance. Users can skip configuration or defer authentication.

The preferred setup path is:

1. Ask whether setup should be project-level or user-level.
2. Select the connection and keep the chosen profile through detection, installation and verification.
3. Show the install review before installation approval or browser authentication, including when no setup IDs are actionable.
4. Show actionable tools within the requested scope. Offer detected Claude Desktop separately for manual connection via the Claude directory, even when it is the only option. `actionableIds` includes MCP setup and requested guidance-only repair, while `installableIds` remains MCP-only.
5. Honor selected tools; offer configure-all only when the user wants setup across their detected tools.
6. Install only approved automatic targets with the matching staged install command. Approval is an explicit yes in chat for each run, naming the tools, scope, MCP server, skills and instruction files; a host's tool-permission prompt does not count.
7. Follow staged authentication eligibility. Hosted setup, guidance repair and unchanged local connections alongside hosted setup do not trigger CLI login. Obtain consent for each host sign-in.
8. Verify automatic configuration by detection. Verify hosted OAuth and tool discovery in each host, including Claude Desktop. Verify local sessions with `auth status`.

The skill classifies staged detection before review or authentication: no detected tools stop with installation guidance, unsupported-only project results offer user-level detection, and already-configured supported tools may continue to review and auth. Treat the emitted `suggestedCommand` as a suggestion: validate it against the documented command, detected IDs, and approved scope instead of executing returned shell strings verbatim. Staged commands include `--json` for structured outcomes; setup and verification preserve `guidanceRequested`, including `--no-guidance` for plain MCP. Structured install instructions distinguish intentional guidance opt-out, installed, already configured, unsupported/skipped, and failed outcomes. The selection model keeps MCP targets, guidance-repair targets, and reporting-only configured agents separate, so unselected agents are never retargeted. Guidance-only or historical-skill cleanup changes no MCP configuration and does not authenticate; an empty selection is a no-op. The skill still requires review acknowledgment before writing MCP config or launching browser OAuth. The review states that GitHits queries and public package, repository, and documentation targets are sent to GitHits services, explains local-workspace behavior, and says that only a new coding-agent session is needed after changes; the terminal and machine do not need restarting. Local login is not offered as a Grok Build readiness check because Grok Build owns the remote MCP OAuth session.

For local sign-in, staged recovery takes precedence over a stale local
session. An unsaved refresh requires approval for `login --force` after
storage is writable. A `not_checked` result with a reason and no command
calls for the reported recovery steps. Invalid settings are fixed privately. Ordinary
sign-in still checks for an active session first.

## Project And User Setup Scope

Recovery preserves the approved setup scope and sign-in authorization. Printed
OAuth links are checked against the authorization endpoint discovered from the
configured MCP server before being relayed; custom domains and Supabase project
hostnames are both supported. Secure-storage failures stop onboarding rather than switching to
plaintext credential files. Returned verification commands are checked against
the documented detection form before execution, including during recovery.

The current CLI supports both user-level and project-level staged setup.

User-level setup configures detected tools globally for the current user account on the machine:

```bash
npx -y githits@latest init --detect-agents --json
npx -y githits@latest init --install-agents <ids> --json
```

Project-level setup writes project-local MCP files into the current repo:

```bash
npx -y githits@latest init --project --detect-agents --json
npx -y githits@latest init --project --install-agents <ids> --json
```

User-level setup should be offered first and marked recommended for onboarding because it makes GitHits available wherever the user works with the detected agents. Project-level setup remains available for repo-specific or team setup, and the skill must explain that project-local MCP files may be committed. It must not offer tools with `unsupported_project_config` for project-level installation.

Agents should use structured choice UI for both setup scope and tool selection whenever available. The scope choices are `My user account (Recommended)` and `This project only`. Honor existing tool selections; offer individual actionable tools and configure-all only when the user wants broad setup. Agents should not ask users to type comma-separated tool IDs unless no structured choice mechanism is available.

With guidance selected, local MCP setup writes all four skills and their
reference files; remote MCP setup writes only `githits-mcp` plus verified
instruction blocks. Interactive direct CLI setup writes `githits-code` and
`githits-package`, including references, plus the CLI instruction block where
no GitHits block exists, and retains existing MCP settings.
The MCP routes ask for guidance through a descriptive selector; direct CLI skills
are integral to that route. Public onboarding skill updates follow the release
branch lifecycle recorded in the backlog. The
shared `.agents/skills` root is used at `~/.agents/skills/` for user scope and
`.agents/skills/` for project scope by Grok Build (Cursor), Windsurf, VS Code/Copilot, Cline,
Codex CLI, Pi, Gemini CLI, OpenCode, Zed, Junie, Qwen Code, and Kilo Code.
Claude Code, Kiro, Factory Droid, Antigravity user scope, and Hermes user scope
use their verified native roots. Antigravity project scope uses the shared root;
Hermes project scope is not supported. A shared root may be discovered by every
compatible agent that reads it, but agent-specific instruction files are
changed only for selected agents.

Local MCP startup can refresh eligible installed `githits-mcp` guidance; see the
[installed MCP skill lifecycle](init-guidance-and-expanded-agent-support.md#installed-mcp-skill-lifecycle)
for the byte contract, scope, policy, and preservation rules.

## Codex Execution Guardrails

Codex has been observed delegating onboarding shell commands to subagents or background tasks. The skill requires inline execution because setup commands need sequential user approval and visible failure handling.

Onboarding commands such as `npx -y githits@latest`, detection, login, and setup should run in the current agent session. The skill intentionally keeps `npx -y githits@latest` inline rather than allowing background package fetches. If official detection fails or appears stuck, agents should stop and report the detection failure instead of inspecting package internals, manually probing tools, killing processes, or inferring install IDs.

## Detection Probe Reliability

Agent detection may call read-only third-party CLI probes such as the platform binary lookup and bounded `codex --version` probe for Codex, Codex MCP inspection, `gemini mcp list`, and Pi package-manager bin lookups. A missing, failing, timed-out, or unlaunchable Codex version probe means Codex is not detected. Claude Code is different: its user-scoped MCP state is inspected structurally from `$CLAUDE_CONFIG_DIR/.claude.json` when that variable is non-empty, otherwise `~/.claude.json`; only `mcpServers.githits` is classified. The Claude file check returns `configured`, `non_canonical`, `disabled`, `not_configured`, or `probe_failed` and does not invoke a Claude MCP inspection command. Command probes retain their bounded timeout behavior so one slow or stuck agent CLI cannot prevent `init --detect-agents --json` from returning. File reads map missing state to `not_configured` and unreadable or malformed state to `probe_failed`; setup blocks mutation when the initial state is inconclusive. Setup and verification reread structured state rather than parsing human-readable MCP output.

Set `GITHITS_INIT_TRACE=1` to diagnose detection hangs. Trace mode writes progress to stderr only and keeps JSON stdout parseable. It reports scan start/end, per-agent probe start/end, elapsed time, exit codes, and probe timeouts without logging environment values or secrets. File probes include only their resolved path and sanitized result category; they never include file contents, parsed values, or read/evaluator error text.

## Why Fully In-Agent Signup Is Future Work

The current OAuth flow starts a local callback server and relies on browser authorization. That is appropriate for secure CLI login, but it means an agent cannot complete the entire account creation flow without user approval outside chat.

A future perfect-state flow should add a structured agent-native command, for example:

```bash
githits onboard --json
```

or an OAuth Device Authorization implementation. A future command should return machine-readable state for:

- already authenticated
- waiting for user approval
- authorized and stored
- expired or denied
- storage failure

The backend could create the GitHits account during the authorization step, then the CLI would store tokens using the same auth storage path as `githits login`.

## Testing Strategy

Static tests protect the skill contract by checking that onboarding files exist, required commands are present, and auth safety guardrails remain in place.

Agentic evals exercise whether real agents discover and follow the skill. The onboarding workload asks the agent to set up GitHits without giving command instructions, so command choice should come from the skill itself.

Agentic eval results are qualitative. Review `tool-calls.json` for actual tool
use, `final.json` for the neutral answer and confidence, `report.json` and
`metrics.json` for derived usage, and `isolation-violations.json` for trace
validation failures rather than treating a live-agent pass/fail as deterministic
CI evidence. Treat usefulness or quality as reportable only when a later grading
stage provides it.

## Deferred product feedback

Qualitative onboarding evaluation surfaced three pre-existing policy questions
that require product feedback:

- When structured choice UI is unavailable, should a single-turn session use a
  documented fallback flow?
- Should fully configured and authenticated read-only verification request a
  fresh data-handling acknowledgment?
- Should absence of MCP tools in the current session make readiness explicitly
  incomplete?

This feature branch records the questions only; it does not change the public
`skills/githits-onboarding/SKILL.md`.

## Published skill lifecycle

The public `skills/githits-onboarding/SKILL.md` was reviewed with this CLI
increment. It contains no `init uninstall` reference and its existing
description is host-neutral; it is not edited in this feature branch.
Behavior-dependent public skill changes are made on the release branch only
after the corresponding CLI behavior is included, so published skill indexes do
not advertise unreleased behavior.
