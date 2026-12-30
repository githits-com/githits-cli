# CLI Commands

## Purpose

The CLI exposes setup/auth commands, `doctor`, `example`, top-level indexed `search` / `search-status`, `read`, `list`, `grep`, and the `code`, `docs`, and `pkg` command groups by default. `research`, `code diff` and `resolve` are available by default. MCP-parity commands share business logic with the MCP tools through the same service interfaces and shared utilities. Unified search shares its presentation model and text formatter with MCP; `list` and unified `grep` use the same request, result, error, and text helpers on both surfaces. Legacy `githits code grep` retains its separate single-target repository-file contract.

## Experimental CLI commands

The CLI has no experimental commands and no command-level opt-in. A legacy
`[experimental] tools = true` (or `false`) in `config.toml` is ignored by every
CLI command, including when the section is malformed; only `githits mcp start`
reads it for the local MCP seam described in
[experimental tools](../experimental-tools.md). Stable commands that need
authentication render malformed auth/config failures as the stderr-only
`INVALID_ARGUMENT` JSON envelope when `--json` is requested; terminal output
remains human-readable.

## Commands

| Command | Required Args | Options | Description |
|---|---|---|---|
| `init` | — | `-y, --yes`, `--remote`, `--local`, `--skip-login`, `--no-browser`, `--port <port>`, `--project`, `--detect-agents`, `--install-agents <ids>`, `--guidance`, `--no-guidance`, `--json` | Set up hosted MCP (interactive default) or local CLI integrations for coding agents; interactive setup asks whether to configure user-level or project-level MCP where supported; guided setup installs supporting instructions unless opted out; staged flags support agent-safe non-interactive onboarding |
| `uninstall` | — | `-y, --yes`, `--project`, `--keep-guidance` | Canonically remove GitHits MCP configuration and guidance from coding agents or supported project-local MCP files; `init uninstall` remains a compatibility alias with identical options and behavior |
| `init uninstall` | — | `-y, --yes`, `--project`, `--keep-guidance` | Compatibility alias for the top-level `uninstall` command |
| `login` | — | `--no-browser`, `--port <port>`, `--force` | Authenticate with browser OAuth using a loopback callback on the machine running GitHits |
| `example <query>` | `<query>` | `-l, --lang <language>`, `--license <mode>`, `--explain`, `--json` | Search for code examples |
| `search <query>` | `--in <target>` | `--source <source>`, `--kind <kind>`, `--category <category>`, `--path-prefix <prefix>`, `--intent <intent>`, `--public`, `--name <name>`, `--lang <language>`, `--allow-partial`, `--no-allow-partial`, `--limit <n>`, `--offset <n>`, `--wait <ms>`, `--json` | Unified indexed search across dependency/repository code, docs, and symbols. Defaults to 10 results. |
| `search-status <search-ref>` | `<search-ref>` | `--wait <ms>`, `--json` | Check progress, fetch partial hits, or fetch final results for a prior unified search; waits up to 30 seconds by default |
| `doctor` | — | `--json` | Print redacted diagnostics for GitHits runtime, environment, service URLs, config, and auth storage |
| `resolve <name>` | package, public repository, or documentation-site name | `--query`, `--registry`, `--prefer-kind`, repeatable `--intent-hint`, `--limit`, `--verbose`, `--json` | Resolve a human-provided name to ranked concrete targets for follow-up commands |
| `settings` | — | `--json` | Show canonical preferences, privacy and terms, and account limits |
| `settings show` | — | `--json` | Explicit form of `settings` for showing all account settings |
| `settings get <key>` | setting key | `--json` | Read one writable setting using its public CLI name |
| `settings set <key> <values...>` | setting key and typed value(s) | `--json` | Selectively update one writable account setting |
| `settings clear <key>` | clearable setting key | `--json` | Clear the default language or replace blocked license IDs with an empty list |
| `settings terms` | — | `--json` | Show the current Terms of Service acceptance state |
| `settings terms accept` | — | `--yes`, `--json` | Confirm and accept the current Terms of Service |
| `pkg info [spec]` | package spec or repeatable `--package` | `--verbose`, `--json` | Inspect up to 30 package releases, including downloads, license and vulnerabilities |
| `vulns <ids...>` | one or several CVE/OSV IDs or recorded aliases | `--verbose`, `--json` | Attributed source and backend-grouped affected packages across IDs; reads all available package pages with explicit partial outcomes |
| `pkg vulns <spec...>` | one package (optional `@version`) or 2–30 exact pins | `--severity`, `--scope`, `--include-withdrawn`, `--transitive`, `--details`, `--verbose`, `--json` | List known vulnerabilities for a package (npm/pypi/hex/crates/nuget/maven/packagist/rubygems/go/swift/pub), optionally including affected versions resolved in its dependency graph |
| `pkg deps <spec>` | package spec (optional `@version`) | `--lifecycle`, `--depth`, `--issues`, `--verbose`, `--json` | Analyse dependencies: direct runtime deps, structured groups, optional capped transitive graph, and opt-in dependency issue analysis (npm/pypi/hex/crates/nuget/maven/zig/vcpkg/packagist/rubygems/go/swift/pub) |
| `pkg changelog <spec>` | package spec (`registry:name[@version\|@from..to]`) | `--from`, `--to`, `--limit`, `--changes`, `--no-body`, `--verbatim`, `--verbose`, `--json` | All parsed statements with available classifications. `--changes` filters; `--verbatim` shows original notes instead, `--verbose` is its deprecated alias; `--no-body` shows only the timeline. |
| `pkg upgrade-review [spec]` | single package spec with current version plus `--to`, positional package range, OR repeatable `--package` ranges | `--to`, repeatable `--package`, `--changes <view>`, `--no-transitive-security`, `--dependency-issues`, `--min-severity`, `--verbose`, `--json` | Compare current and target versions for vulnerabilities, release-note statements, compatibility and dependency changes, and security evidence. `--changes` filters detailed quotes; whole-range counters and batch ranking remain unchanged. Reports evidence without a package verdict. |
| `docs list <spec>` *(legacy compatibility)* | package spec (optional `@version`) | `--limit`, `--after`, `--verbose`, `--json` | Help points hosted-site browsing to `githits list site:<host[/path]>` and package-local docs to the package target. Existing execution remains unchanged: text emits target-based read commands; JSON retains `docsReadTarget`, stable `pageId`, provenance `sourceUrl`, and exact repo-file metadata when available. |
| `list <target> [paths...]` | package, repository, or `site:<host[/path]>` target; optional literal paths/globs | `-R, --recursive`, `-s, --silent`, repeatable `--file-type`, `--language`, `--intent`, `--limit`, `--after`, `--wait`, `--json` | List one package/repository source inventory, including package-local documentation files, or one explicitly targeted hosted site. Text is one path per line with `/` on directories; the header reuses backend-authored read targets for follow-up, while `--silent` emits only paths for piping. JSON carries exact actions, cursors, and metadata. |
| `grep <pattern> <targets...>` | ordered package, repository and `site:` operands | `-F/--fixed-strings`, `-i/--ignore-case`, `-s/--case-sensitive`, `-A`, `-B`, `-C`, repeatable `--path`, `--path-prefix`, `--glob`, `--corpus`, `--limit`, `--cursor`, `--wait`, `--json` | Regex, case-sensitive and zero-context defaults; all repository files plus independently selected hosted package docs. Text groups matching rows beneath numbered copyable file/page locators, with native highlighting, one Sources summary and reusable read templates; coverage gaps and continuation stay visible. JSON preserves all selected fields and backend occurrence order. See [unified grep](unified-grep.md). |
| `read <target> [path]` | docs target/page ID, explicit `site:` target with page path, compact `target#symbol`, or package/repo target with exact path or selector | `--selector`, `--literal-path`, `--lines`, `--start`, `--end`, `--wait`, `--verbose`, `--json`; `--repo-url` and `--git-ref` retain legacy repo addressing | Compact unified read passes the locator unchanged to the backend and presents the returned code, docs, or symbol-resolution type. A `site:` path selects hosted documentation; other exact paths narrow code selection. `--selector` selects a docs heading or indexed code symbol. HTTP(S) URL fragments and emitted repository docs page IDs retain their backend-resolved documentation behavior. The compact path calls `ReadService`/`Query.read` once. `--repo-url` remains the legacy compatibility path without selector. See [unified read](unified-read.md). |
| `docs read <target>` (deprecated alias) | emitted `docsReadTarget` or historical page ID | `--lines`, `--verbose`, `--json` | Read a documentation page by preferred target or compatible page ID. Default output is content-only; `--lines` fetches a bounded range for long pages. |
| `code diff <target> <from>..<to>` | unversioned package/repository target and exact range, or `--repo-url` and range | `--patch`, `--stat`, `--name-only`, `--name-status`, `--max-files`, `--max-patch-bytes`, `--verbose`, `--json`, one glob after `--` | Compare bounded repository-wide source trees resolved from package versions or repository refs; stable public and local MCP expose `code_diff`, with hosted availability following package adoption and deployment |
| `code files [spec] [path-prefix]` *(legacy compatibility)* | package spec OR `--repo-url` with optional `--git-ref`; optional `[path-prefix]` | `--path`, repeatable `--glob`, repeatable `--ext`, repeatable `--file-type`, repeatable `--language`, repeatable `--file-intent`, repeatable `--exclude-intent`, `--exclude-docs`, `--exclude-tests`, `--hidden`, `--limit`, `--wait`, `--verbose`, `--json` | Help points to `githits list`. |
| `code read <spec?> <path>` (deprecated alias) | package spec OR `--repo-url` with optional `--git-ref`; plus `<path>` | `--literal-path`, `--lines`, `--start`, `--end`, `--wait`, `--verbose`, `--json` | Read a file's contents. Plain output is the raw file bytes (pipe-friendly); `--verbose` adds a header and a line-number gutter. `--lines 10-40` concise form; `--start`/`--end` equivalent. Binary files show a sentinel line. |
| `code grep [spec] <pattern> [path-prefix]` | package spec OR `--repo-url` with optional `--git-ref`; plus `<pattern>` and optional `[path-prefix]` | `--path`, repeatable `--glob`, repeatable `--ext`, `--regex`, `--case-sensitive`, `-C/-A/-B`, `--exclude-docs`, `--exclude-tests`, `--limit`, `--per-file-limit`, `--cursor`, `--symbol-field`, `--wait`, `--verbose`, `--json` | Deterministic text grep over indexed dependency or repository source. Defaults to whole-target, literal, Unicode-aware case-insensitive matching; `--per-file-limit` defaults to `--limit`. Narrow with `[path-prefix]`, `--path`, `--glob`, or `--ext`. Plain output is `file:line:text`; `--verbose` groups matches by file. |

Every TypeScript CLI `--wait` flag accepts 0 to 210000 milliseconds and
defaults to 30000 milliseconds where preparation applies. Unified grep
continuations always use zero.

### `githits init`

```
githits init                                      # Interactive: choose MCP or CLI setup, then agents
githits init --yes                                # Interactive shortcut: configure all detected unconfigured agents
githits init --skip-login                         # Skip authentication, configure tools only
githits init --local --no-browser                 # Print local CLI sign-in URL instead of opening a browser
githits init --local --no-browser --port 8765             # Fix the callback port for an SSH tunnel
npx -y githits@latest init --detect-agents        # Agent-safe discovery: scan and print detected agent IDs/statuses
npx -y githits@latest init --detect-agents --json # Machine-readable discovery output for agents
npx -y githits@latest init --install-agents cursor # Agent-safe install: configure only explicit detected IDs
npx -y githits@latest init --install-agents cursor --no-guidance # Agent-safe plain-MCP install
npx -y githits@latest init --project --detect-agents # Agent-safe project discovery for current repo
npx -y githits@latest init --project --install-agents cursor # Agent-safe project install for explicit IDs
githits uninstall                                 # Interactive: choose user-level or project-level uninstall
githits uninstall -y                              # Non-interactive: remove all detected user-level GitHits MCP configs
githits uninstall --project                       # Explicit project-level uninstall
githits uninstall --project --yes                 # Non-interactive project-level uninstall
githits uninstall --yes --keep-guidance           # Remove MCP config but retain GitHits guidance
githits init uninstall --yes                      # Compatibility alias for the root command
```

Interactive `init` defaults to hosted MCP. After choosing agents, a selector
offers recommended skills/instructions or MCP only. The local-first option uses local CLI integrations where
supported and remote otherwise, with opt-in local experimental features.
`--remote` / `--local` select a profile explicitly; `--remote --no-guidance`
configures plain hosted MCP. In a terminal, `--yes` skips setup prompts.
Scripts without a terminal use staged discovery and explicit installation.
Both flows preserve an existing canonical transport and use local-first for
fresh targets when no profile is selected. See
[init profiles and guidance](init-guidance-and-expanded-agent-support.md) for
native host contracts, guidance placement, and the Desktop directory handoff.

The direct CLI option installs code/package skills with their reference files
and the CLI instruction block where no GitHits block exists, retains MCP
settings and offers CLI sign-in. It checks auth even when those
skills already verify. No global CLI installation is required; skills can use
`npx`.

Local MCP integrations and direct CLI setup use GitHits CLI OAuth. `--no-browser` and `--port`
control that local login flow; hosted authentication belongs to each agent.
MCP configured-only and guidance-only work never starts local sign-in. Configuration
checks are bounded/local and distinguish malformed, disabled, absent, and
non-canonical entries before mutation.

### Browser authentication over SSH

The callback listener binds to `127.0.0.1` on the host running GitHits. A
browser on a different host cannot reach that listener through its own
loopback address. Use the same fixed port on both sides of an SSH local
forward.

On the computer that has the browser:

```sh
ssh -N -L 8765:127.0.0.1:8765 user@remote-host
```

On the remote GitHits host:

```sh
githits init --local --no-browser --port 8765
# or, after setup:
githits login --no-browser --port 8765
```

Keep the tunnel open until sign-in completes. Without an explicit port, the
CLI reuses the saved port if available or asks the operating system
for a free port. Follow the printed forwarding instructions for that port. CLI port
values are strict integers from 1 to 65535.

This callback flow requires a person to complete sign-in. CI and other
unattended workloads should use `GITHITS_API_TOKEN` from a secret manager.

Interactive setup selects user or verified project scope, detects tools, shows
actual connection/guidance changes, asks for confirmation, performs applicable
local sign-in, then installs and verifies. With no TTY, plain init only prints
agent-safe guidance and rejects `--yes` before side effects. Staged detection
and explicit `--install-agents` are the unattended path; they do not run login.

Staged JSON keeps `installableIds` MCP-only and `actionableIds` MCP or guidance
repair. `setupProfile` records `remote`, `local`, or `preserve`; entries report
the effective profile/transport. `manual_action_required`, `manualAction`, and
`manualActionIds` describe Claude Desktop's directory connection separately.
Manual targets never enter automatic installation counts or suggested commands.
Every non-null `suggestedCommand` includes `--json` and preserves the explicit
selector, scope, IDs and `--no-guidance`. Agents must obtain selection approval
and use the emitted scoped detection command for verification rather than
rerunning interactive init or choosing `--yes` without user intent.

Host definitions list the 22 supported agents and supported project
paths. Claude Desktop uses https://claude.ai/directory/githits at user scope
only; it performs no automatic MCP/skill setup and retains legacy local config.
Grok Build (Cursor) uses hosted MCP in both profiles. Claude Code reuses an enabled GitHits
plugin's hosted server; Gemini retains legacy extension cleanup;
Codex remote writes TOML before separate host OAuth. Q remote uses its existing
global map. Entirely hosted setup avoids constructing CLI auth dependencies;
JSON for the `cursor` target alone retains `managed_by_cursor`, other hosted-only targets use
`managed_by_host`, and mixed runs report per-host `remoteAuth` actions. A partial
failure exits 1. Staged setup checks CLI sign-in only for usable local MCP
changes. It retains sign-in steps for working hosted connections, even when
another tool failed.

Project configuration may be committed like other tooling files. Unsupported
project targets are excluded with reasons. Claude Code, GitHub Copilot and Pi with
`pi-mcp-adapter` can share the same `.mcp.json` entry. Detection and review
disclose the effects of changing that entry. When setup creates `.mcp.json`
alongside `.github/mcp.json`, Copilot CLI stops reading the latter file.
Staged setup reports this in text and JSON. Uninstall removes GitHits
entries but leaves the files in place. Pi's built-in MCP client uses `.pi/mcp.json`. Gemini
may ignore project settings in untrusted workspaces. See the implementation
profile document for the complete host/location contract.

Interactive login creates the login container lazily. Staged setup reads
sign-in status through the local auth dependencies and never starts login.
Tool detection and configuration do not require authentication.

The top-level `githits uninstall` command reverses the tool configuration performed by init; `githits init uninstall` remains a compatibility alias with the same flags and behavior. In interactive mode it first asks whether to remove user-level config or project-level config. User-level uninstall scans the same supported agents, removes only GitHits MCP/plugin entries, and leaves authentication credentials untouched. Unless `--keep-guidance` is passed, interactive user uninstall also removes the four canonical GitHits skills and their declared reference files, plus exact historical Cline/Junie `githits-mcp/SKILL.md` files owned by the selected tools. Guidance usable by an unselected detected tool is retained, including shared targets, and a selected tool retains its guidance when its MCP removal fails. Non-interactive `--yes` and user uninstall with no configured MCP target clean every verified user guidance target; project uninstall skips guidance whose removal would change user files. Unrelated skills and directories are preserved. Use `npx githits@latest logout` separately to remove stored credentials. For Claude Code, user-level inspection reads `$CLAUDE_CONFIG_DIR/.claude.json` when `CLAUDE_CONFIG_DIR` is non-empty, otherwise `~/.claude.json`; it inspects only `mcpServers.githits`, skips an already-absent removal, and rereads the structure after mutation. Malformed or unreadable Claude state blocks MCP mutation. Config-file uninstall removes `GitHits`/case-variant server entries while preserving other MCP servers and user settings; MCP host-config cleanup preserves the host config files and directories. Project uninstall uses the verified project config paths above, removes only GitHits entries from project-local files, preserves unrelated servers/settings, and best-effort removes legacy `.githits/init/project-setup.json` markers from earlier versions. For Pi, uninstall removes only the `GitHits` entry: from `mcp.json` in the Pi agent directory at user scope, and from both `.mcp.json` and `.pi/mcp.json` at project scope. It never runs Pi and leaves `pi-mcp-adapter` installed, because other MCP servers can use it. This also cleans up stale entries after Pi itself is removed. Project uninstall exits 1 before any changes in the home directory or when a project entry shares a user config entry. Once these checks pass, project uninstall is best-effort across supported config paths: missing files and files without GitHits are skipped, malformed/read-only/write-failing files are reported in the final summary, and the command exits 1 only after all possible removals have been attempted. JSON and JSONC edits preserve unrelated source text, comments and formatting during setup and removal. Codex user/project TOML setup and removal preserve unrelated comments, formatting and settings through targeted server-entry edits validated before atomic write. User paths honor `CODEX_HOME` or default to `~/.codex/config.toml`. Claude connector disconnection belongs to Claude; CLI uninstall only cleans legacy Desktop local config.

Guidance cleanup attempts each in-scope skill and managed-block target independently. Already-absent targets are quiet, selected skill-directory links are unlinked without deleting the linked copy, and hard failures keep their target path while later targets continue. Guidance is rendered separately from MCP agents: changed or failed paths are shown, one line counts only installed guidance locations kept for other tools, project guidance linked to user files is identified by path, only native may summarize unchanged user guidance in one row, guidance affects the headline and exit status, and agent counts exclude it.

For automation, `githits uninstall --yes` is user-level only and never touches project files. Use `githits uninstall --project --yes` for non-interactive project-level removal. The nested `githits init uninstall` form remains supported for compatibility.

**File structure:** The init command uses a subdirectory (`src/commands/init/`) because it has distinct submodules (agent definitions, setup handlers, orchestrator). This is an accepted variation for commands with significant internal complexity.

### `githits settings`

```sh
githits settings
githits settings --json
githits settings show
githits settings get license-mode
githits settings set license-mode safe
githits settings set marketing-emails disabled
githits settings set blocked-license-ids 0198a7d0-6750-7ace-a68c-418062117d95 0198a7d0-6750-7ace-a68c-418062117d96
githits settings clear blocked-license-ids
githits settings terms
githits settings terms accept
githits settings terms accept --yes --json
```

Settings calls the self-scoped account API with the active credential. The root
command and `show` display all settings. `get`, `set`, and `clear` use a
whitelisted public key schema: `default-language-id`, `license-mode`,
`blocked-license-ids`, and `marketing-emails`. The schema validates each value
and maps it to the canonical API field, so the CLI does not expose the negative
`marketing_email_opted_out` storage name. `marketing-emails` accepts
`enabled`/`disabled`; `license-mode` accepts `safe`/`yolo`/`custom`; blocked
license IDs are an atomic list replacement. `clear blocked-license-ids` sends
an explicit empty list, while `clear default-language-id` sends null.

JSON overview and update output remains the canonical settings object.
`settings get <key> --json` returns `{key, value}` using the public key and
value. Every mutation sends exactly one selective PATCH. JSON batch input is
intentionally omitted until an atomic multi-setting workflow is required.

Terms acceptance prompts unless `--yes` is supplied. In the TypeScript CLI,
No and Ctrl-D return `{"accepted":false}` in JSON mode. Ctrl-C interrupts
the command without emitting an answer. OAuth sessions are
force-refreshed after the write so subsequent requests receive the updated JWT
claim. Static `GITHITS_API_TOKEN` credentials are not refreshed; their terms
state is re-evaluated server-side without token refresh. If acceptance succeeds but
OAuth refresh fails, output reports the saved acceptance and instructs the user
to run `githits login --force`.

The TypeScript and native commands use `GITHITS_ACCOUNTS_URL` or the Accounts
endpoint for the selected environment. They fetch and update settings on the
account. The local auth configuration supplies credentials, and the existing
OAuth store records any rotation after Terms acceptance. Terms acceptance from
noninteractive sessions requires `--yes`. Both commands validate setting values
and obtain any required confirmation before loading account credentials. Their
Accounts clients treat redirects as failed requests.

If the Accounts API rejects the bearer, Settings exits with `AUTH_REQUIRED`
and `details.authSource` set to `server` in JSON. Terminal output gives sign-in
guidance. The rejected account request ends after the first response.

Accounts throttling returns `RATE_LIMITED` with the supplied retry delay.
Accounts network failures, deadlines and server errors return retryable
`NETWORK`, `TIMEOUT` and `BACKEND_ERROR`. Invalid settings, missing confirmation
and invalid service URLs return `INVALID_ARGUMENT`. Access refusals return
`ACCESS_DENIED`. These local and access errors do not invite a retry.

Downstream REST and GraphQL clients recognize the structured
`TERMS_ACCEPTANCE_REQUIRED` response, refresh OAuth at most once, and retry at
most once. A still-gated request returns the stable
`githits settings terms accept` remediation plus the authenticated web
acceptance URL; personal and project API keys in either prefix generation never enter a refresh loop.

### `githits example`

If example search or Research requires sign-in, text and JSON output include
sign-in guidance. JSON uses `REAUTH_REQUIRED`, `retryable: false`, and
`details.reauthUrl` when a sign-in link is available. Interactive commands and
local MCP can open the page automatically; noninteractive commands and `--json`
return the guidance. Finish signing in, then retry the request.

```
githits example "how to use express middleware"
githits example "how to use express middleware" --lang javascript
githits example "async file reading" -l python --license yolo
githits example "react hooks patterns" -l typescript --explain
githits example "react hooks patterns" -l typescript --json
```

The query and any explicit `--lang` must contain non-whitespace text. Both
CLIs treat Unicode whitespace and byte order marks alone as blank in Example
and Research arguments.

Default output is markdown with source provenance. `--lang` is optional; omit it to infer the language. If GitHits cannot match `--lang`, the error lists languages to retry with. With `--explain`, an AI-generated explanation is included alongside the code example. With `--json`, output is `{ "result": "<markdown>", "solution_id": "<uuid>" }` (`solution_id` is included when the markdown ends with the saved-example footer). The MCP `get_example` tool always sends `include_explanation: false` since LLMs don't need the extra context.

The command requests CLI source syntax from the backend in both text and JSON
modes. Supported code references include copyable `npx githits@latest read ...`
calls with the cited revision and path; original source links and licenses remain.
Unsupported references remain links. Calls are suggestions and are never executed
automatically. Text output removes terminal controls while preserving Markdown
layout; JSON keeps the returned Markdown verbatim.

API rate-limit and timeout responses use the shared structured error envelope.
The TypeScript CLI allows more time for example generation than for metadata
lookups. The [native client](rust-workspace.md) allows 245 seconds for examples
and 250 seconds for metadata.
When the API supplies `Retry-After`, JSON output preserves it as
`details.retryAfterSeconds`; terminal output provides the same retry timing in
plain language. A generation interrupted by a timeout, network failure or server error may already be saved. Check saved
examples before submitting another request.

### `githits search`

```
githits search "router middleware" --in npm:express
githits search '"body parser" OR multer' --in npm:express --source docs
githits search "compose" --in npm:lodash --source code --kind function
githits search "debounce" --in npm:lodash --source symbol
githits search "middleware" --in site:expressjs.com --source docs
githits search "composeArgs" --in npm:lodash --name composeArgs --json
```

Unified search spans indexed dependency and repository code, docs, and explicit symbols. The positional query is the backend discovery syntax, not a raw pass-through to a per-source search engine. It supports implicit `AND`, uppercase `OR`, parentheses, unary `-`, quoted phrases, semantic qualifiers (`kind:`, `category:`, `path:`, `lang:`, `name:`, `intent:`), and routing qualifiers (`registry:`, `package:`, `version:`, `repo:`). Structured flags are compiled together with the query using `AND` semantics before the request reaches the backend.

**Decision guide.** Use `githits example` for code examples from projects across open source. Use `githits search` for indexed dependency/repository search. Use `githits search --source symbol` when you want symbol-shaped unified search.

**Targets.** `--in <target>` is repeatable and required. Mix target kinds in
one request; exact duplicates are removed while preserving order.

| Scope | Target examples |
| --- | --- |
| Package artifact or manifest root | `npm:express`, `pypi:requests@2.32.3` |
| Swift or Zig package subpath | `swift:github.com/owner/repo`, `zig:gh/owner/repo` |
| Whole repository | `github:org/repo@ref`, `codeberg:owner/repo`, `gitlab:group/subgroup/project`, `lp:project`, `lp:~owner/project/+git/repo` |
| Hosted documentation | `site:host/path`, normally with `--source docs` |

Packages require an explicit registry. Use a repository target for a full
repository or sibling packages. Supported full repository URLs are accepted;
GitHub also accepts `github.com/org/repo`. Launchpad accepts short project,
owner-scoped and distribution-source defaults, as well as complete Git paths.
HTTPS `code.launchpad.net` and `git.launchpad.net` URLs accept the same paths.
See [repository target grammar](repository-targets.md#launchpad-git-targets)
for all Launchpad forms and URL rules. Omitted versions/refs request the latest
package release or repository default branch. Output uses `provider:path@ref`;
refs may contain later `@` characters.

**Sources and filters.** `--source docs|code|symbol` restricts results to one evidence type; omit it to let GitHits select the best sources. Use `--source symbol` when you want symbol-shaped search results. `--category` is the broad filter (`callable`, `type`, `module`, `data`, `documentation`); `--kind` is the precise taxonomy. `--path-prefix`, `--intent`, and `--public` narrow the result set further. For docs-only search, code/symbol-only filters (`category`, `kind`, `file_intent`, `public_only`) are ignored client-side because the backend docs source rejects them. `--name` and `--lang` compile into query qualifiers instead of becoming separate backend fields.

**Intent filter.** When `--intent` is omitted, unified search sends no file-intent filter. Pass `--intent production` or another specific intent only when you want to narrow the result set. Some sources can still ignore `fileIntent`; when they do, the JSON `sourceStatus` block and terminal notes report that explicitly.

**Returned hits and background indexing.** The CLI and MCP search default to `allowPartialResults: true`, returning evidence from ready target/source pairs while others prepare. CLI `--no-allow-partial` and MCP `allow_partial_results: false` require an atomic result across runnable pairs; CLI `--allow-partial` remains accepted. Every result-bearing initial JSON payload includes the backend's exact `partialResults` Boolean; a response with no result snapshot omits that field. CLI `--json` and MCP `format: "json"` share this additive structured truth. If required indexing, crawling, or refresh work does not complete within the wait window, an active response returns a `searchRef` and progress summary. Stale-but-serveable or provisional-but-queryable evidence can accompany the reference while background refresh continues. Use returned hits for lookup now, or read a linked file using its emitted pinned target. When updated results matter, follow the optional rendered `search-status` action for a known active status (`PENDING`, `INDEXING`, or `SEARCHING`). Completed references are stored; a new search is required for later evidence. Provisional results remain visibly marked as still indexing and retain exact served identity. By default, evidence from other ready target/source pairs can be included while remaining work continues. Terminal `DEFERRED` retains any disclosed evidence and exact progress but stops advancing the reference; use that evidence now and start a new search later for a fresher snapshot. Future backend status values remain readable rather than failing response validation. The CLI keeps unknown lifecycle output conservative and does not poll an unrecognized reference. A missing or ambiguous standalone site can instead return target-local recovery without a reference; callers can retry an explicit suggested site label when present. `--limit` defaults to 10 results. `--wait` is in milliseconds (0-210000, default 30000).
**Terminal target recovery and provenance.** The CLI renders one target-state list. Exact `NOT_FOUND` and `UNRESOLVABLE` source states become readable lane-specific reasons such as `package not found: code`, `version unavailable: code`, or `repository ref unresolved: code`. If the target also has searched or indexing evidence, the reason is bare (`not found: symbols`) and coordinate recovery is omitted. A target with no searched/indexing lane gets at most one inline `Fix:` or replayable `Try:` line; package guidance points to its public repository for full-repository or sibling-package evidence. Site suggestions and indexed alternatives stay on the affected target, and package refs remain informational rather than replayable package targets. Completed-empty and terminal site suggestions remain `Try:`-eligible even when the site lane was searched empty. `SYMBOL` readiness is presented as `symbols`, separately from `code`. Target-owned constraints stay inline with their lane; query-wide warnings and unowned source constraints remain one global block. Structured JSON keeps source-status, target-resolution, warning, and hit values unchanged.

Partial mode is the default now that Sources and Preparing disclose which content was searched and which work remains. The backend partialResults Boolean remains authoritative; callers can explicitly require atomic results when all runnable pairs are necessary.

**Output.** CLI human output and MCP `text-v1` use one shared outcome-first formatter. The headline summarizes returned results. Separate notices explain lifecycle when needed; target rows retain readiness and limitations, and pagination follows the hits. Served sources appear as compact bullets under `Sources:`, with known commit dates, historical refs, request aliases, and relevant snapshot or website-crawl limits. Matching provenance is shown once; routine content-category labels and zero-hit source rows are omitted. `Preparing:` identifies actual work and advisory timing; unresolved intent is not repeated when its request alias is already shown, while independently resolved commits remain separate. Target-local state, alternatives, suggestions, constraints and recovery follow when relevant. Repository metadata requires supplied identity facts; hosted documentation retains exact scope. Source and preparation rows use the same wording as grep, list and annotated reads. Hits remain a separate numbered ranked evidence list with their follow-up locators: `[1] npm:express@5.2.1 History.md:169-179 [repo doc] - 5.0.0-alpha.4 / 2017-03-01` or `[2] https://expressjs.com/en/4x/api/router/ [docs page] npm:express - router.route()`. Proven repository snippets use their matched range in the header; candidate hits show a labeled bounded inspection window and visible identifier-query fragments when available. Explicit symbol hits preserve qualified identity, signature detail, kind, and any differing definition range. A differing indexed range without a definition is labelled as a chunk; equal ranges are printed once. Backend `readTarget` owns each read action, independently of evidence coordinates.
Text omits per-hit read actions. Headers retain the target and location for
direct reads; JSON `followUp` retains the backend-selected target, path,
selector, and bounds when an exact replay is needed. Original snapshot
provenance and evidence stay in JSON; internal descriptors are removed through
explicit success/status projections. Qualified
internal IDs remain omitted from default text. Active empty output is `No
results available yet.` Ended searches without returned evidence say `No results
available.`; searched empty results say `No results found.` A separate notice
reports timeout or failure. Query-wide warnings appear once after target rows
and before hits. Optional footers appear in order: `Read:`, `More results:`,
then `Follow-up:`. Read actions use the emitted locator; pagination continues
the original query with the returned offset. An active search reference appears
once under `Follow-up:`, using `githits search-status <ref> --wait <ms>` for CLI
or the native `search_status` call for MCP. Active follow-up waits use the
largest indexing upper bound plus ten seconds, rounded upward to ten seconds and
capped at 120 seconds (120000 ms). Missing ranges use the 30-second default as a
floor; no ranges keep 30 seconds. The examples below show that default.
Completed evidence-status retrieval keeps the default. These are advisory total
indexing durations, not remaining time or a search ETA; JSON progress preserves
the full `indexingEstimates` evidence. See [discovery indexing
estimates](tools.md) for the contract and production backend rollout
prerequisite. CLI enables ANSI emphasis when supported, but removing ANSI leaves
the same hierarchy and wording apart from surface-native actions; line breaks
can differ because CLI uses terminal width while MCP defaults to 80 columns.
`--json` emits the shared stable success/error envelope used by MCP `search`,
including the full initial `query` echo and exact result-bearing
`partialResults` Boolean. Repository hit locators preserve legacy
target-relative evidence coordinates plus `commitSha`, `repositoryFilePath`,
`evidenceRange`, `indexedRange`, and relation-aware `symbolContext`; the
preferred `followUp` renders the backend descriptor with MCP syntax/caps on both
JSON surfaces. JSON remains lossless while text is optimized for agent
decisions.

Repository code/docs display proven numbered `matchedSource` and enclosing scope
metadata, without routine authority captions. Hits without matched source show
one `candidate` header with the bounded read window. Bare identifier queries
show literal fragments visible in contributing indexed title, path, or summary
fields; other cases name the contributing fields when known. The candidate range
is an inspection window, not a verified source match. Summaries and scopes are
not rendered as matched source. A same-file definition that contains the window
adds its kind and qualified name to the header. Older results without repository
evidence still use `Source not shown.`; structured navigation locators remain
available. Proven source is not prose-wrapped or renumbered, match gutters work
without ANSI, and truncation/trust facts remain visible. Crawled documentation
uses its dedicated grapheme-highlighted preview. Text and JSON omit legacy hit
summaries, summary highlights, content safety, and compatibility `focusedSource`;
JSON retains the v31 evidence and navigation locators. See
[repository search evidence](tools.md) for authority, query cost, and rollout details.

The representative CLI n8n active-empty output below is rendered from the shared test fixture:

```text
No results available yet.

- npm:n8n -> 2.36.7
  indexing: code, repository docs; available: n8n.io docs (1,480 pages; capped);
  indexed: versions 2.26.9, 2.26.5, 2.23.2 (+2 more), refs HEAD, master

Follow-up:
  githits search-status fabUr1S3MEVeSgD93pMoSQ --wait 30000
```

**Highlighting and width.** The shared formatter applies backend-provided title and summary spans and uses a small semantic color hierarchy on CLI: active/degraded outcomes and warnings are yellow, failed outcomes are red, primary identities and exact actions receive emphasis, and target details remain plain. Color never carries meaning or changes wording. CLI target details and hit summaries wrap to the current terminal width; MCP uses the shared 80-column fallback.

**Trust signals.** The JSON `sourceStatus` block remains lossless. Shared text groups structured readiness and trust facts under each target, including searched, waiting, unavailable, stale, provisional, and capped coverage. Exact requested/fresh/served divergence appears once only when identities differ; `using:` omits the arrow when it already explains the served snapshot. Raw reason codes, indexing references, promoted duplicate warnings, opaque evidence prose, and the exact `evidenceNotice` remain in JSON. Constraint and warning text retains separate raw lane and target provenance, such as `ignored filter (docs): fileIntent`; known lanes are lowercased and unknown non-empty lanes pass through lowercased. Empty output distinguishes a searched empty snapshot from no result snapshot and selects only an applicable target-local or global action. Hits remain separate from target-state diagnostics.

Contributor-bearing rows omit redundant pair-level `resultCount`, pair-level `coverage`, and healthy resolution metadata from the compact JSON projection. Other source-status signals remain unchanged: ignored / incompatible filters and query features, terminal indexing notes, promoted freshness warnings, and ordered standalone-site recovery targets. Site suggestions come from `suggestedSiteTargets`; the exact `suggestedSiteTargetsTruncated` Boolean is retained whenever suggestions are present. They are advisory labels to retry explicitly, not aliases, and the client never selects or retries one automatically.

When pending or required work can change the disclosed snapshots, the result carries one backend-owned `evidenceNotice`. JSON preserves it exactly; default human output uses concrete target-grouped stale, provisional, or coverage facts and does not render the notice as a generic slogan. A known-active search with a `searchRef` offers `search-status` conditionally when updated results matter. Usable hits lead to lookup or a pinned read first. Completed references are stored and require a new search for later evidence. Terminal `DEFERRED`, `TIMEOUT`, and `FAILED` responses preserve disclosed evidence and direct callers to a later new search when appropriate. Unrecognized statuses retain their raw value without inferred lifecycle semantics. This notice is independent of `allowPartialResults`: pair-level partial results and partial/capped docpack coverage remain separate concepts.

### `githits search-status`

```
githits search-status ref_abc123
githits search-status ref_abc123 --json
```

Follow-up for a prior unified search. Use the `searchRef` only when `githits search` emits an active continuation action and updated results matter. Completed references are stored, not poll targets. Before completion, `search-status` can return an atomic interim result when every runnable target/source pair is serveable; unless the original request used `--no-allow-partial`, it can return a serveable subset while other pairs remain unavailable. Its human output uses the same Sources and Preparing sections as `search`: the headline gives the outcome, lifecycle notices remain separate, target-local state and recovery stay with each identity, hits remain separate, and an optional active continuation can follow.

`PENDING`, `INDEXING`, and `SEARCHING` are active incomplete states and can be checked again with the same reference. `DEFERRED` is terminal even though JSON keeps `completed: false`: the session has stopped following lifecycle work, any stored `result` and progress remain usable, and a later `search` starts a fresh session when needed. `TIMEOUT` and `FAILED` are also terminal.

`search-status` deliberately does **not** reconstruct the original structured request echo. The backend status API exposes progress, final results, and the backend-normalized query string, but it does not expose the original target/filter/defaulting inputs. The JSON payload therefore contains only fields the follow-up endpoint can actually know: `{completed, searchRef?, progress?, result?}`.

With `includeResults: true`, the stored `result` retains the same documentation
contributors and `evidenceNotice` as the initial search result. The CLI uses the
same projection and documentation-source formatter for both commands; contributors are not
duplicated onto generic progress targets. JSON remains the stable, lossless
follow-up contract even when text collapses healthy sources or groups recovery inline.

### `githits research`

```sh
githits research "How does Express routing work?"
githits research npm:express "How is routing implemented?"
githits research --thread <UUID> "Where is that checked?"
githits research "How does Express routing work?" --source-format url --json
```

Registered by default as `research`. One positional
argument is the question; two are target and question. Neither may be blank.
Quote multi-word questions.
With neither a target nor `--thread`, GitHits uses the question to identify a
public package or repository.

Explicit targets remain supported, including documentation-site targets supported
by the backend. `--thread` continues the existing bound scope and cannot be
combined with an explicit target. Use it only when the previous answer needs a
follow-up. Each authenticated Research attempt has a 250-second client deadline.
Credential lookup and refresh use separate timeouts. Human text labels the run ID
"Research run ID". The MCP tool is named `research` in both the local and public
inventories. A rate-limit error says "Try again in N seconds."; a daily-limit
error is not retryable before 00:00 UTC; see [research](research.md#rate-limits).

For a daily limit with an explicit search-compatible target, the CLI shows
`Example: githits search --in TARGET -- 'your query'`. Replace the fixed
placeholder with search terms; the Research question is not replayed. JSON
adds the same template as `details.example`. Error/reset facts and run/thread
IDs remain. The template is not executed; targetless/thread requests and bare
or invalid targets keep generic guidance. This example is CLI-only.

### `githits doctor`

```
githits doctor
githits doctor --json
```

Prints redacted diagnostics for comparing GitHits behavior across terminals or agents. The report includes CLI/runtime identity, selected environment variables, service URL sources, config file status, active and legacy auth storage locations, token/client/metadata presence and timestamps, and recommendations. Secret-bearing values such as tokens, client secrets, API tokens, and proxy credentials are never printed; presence is reported as `set` / `present` only. JSON output uses `schemaVersion: 1` for support tooling.

Doctor removes userinfo, query strings, and fragments from displayed service
URL overrides. It uses the service URL validator and names rejected override
variables without displaying their values. Malformed file diagnostics identify
the file and error type without quoting its content. Auth record output contains
only the known event reason and validated timestamp fields.

Native Doctor reads the same config and plaintext auth records through the
read-only auth diagnostics interface. That interface leaves the keyring and
auth records untouched and uses local files only. The runtime section
identifies the Rust binary, and its API URL probe reports `GITHITS_PUBLIC_API_URL`
or the selected native default URL in both text and JSON. The separate code
navigation probe shows TypeScript configuration for comparing environments.

### `githits resolve`

```text
githits resolve express
githits resolve codex --prefer-kind repository
githits resolve guava --registry maven --limit 3
githits resolve lodahs --prefer-kind package --verbose
githits resolve "pi agent" --query "coding agent CLI" --json
```

Resolves a human-provided package, public repository, or standalone
documentation-site name to replayable targets such as `npm:express`,
`github:openai/codex`, or `site:expressjs.com`. The backend supplies one ordered
presentation list containing direct ranked matches and bounded relation-only
package, repository, and site context. The CLI preserves that order and groups
only contiguous targets with the same non-null `groupKey`; null keys always
remain singleton groups. Each group is numbered once and every additional
identity appears under one `Related targets:` heading. Returned search targets stay
copyable and every member is explicitly direct (with confidence) or related.

Each target keeps its normalized description, capped at 240 characters. Compact
text puts evidence on the same line as the target identity. Packages own
downloads and license, repositories own stars, and sites own documentation
evidence. Package and repository code snapshots remain on their respective
identity lines because they establish different indexed scopes. When a group
has no repository or site target, its package line retains the corresponding
projected stars or documentation fallback, including the compact
linked-repository identity when applicable.
Repository license appears only when no package supplies one. The verified
lowercase `mit` spelling renders canonically as `MIT`; other license strings are
preserved. JSON remains lossless and does not apply presentation ownership.
Human text renders available docs/code evidence when the corresponding
availability flag is true. Site rows with `docsAvailable: false` instead say
`docs: crawled on demand`, whether a page count is positive, zero,
or absent. This readiness fact does not block search: a safe, unambiguous
EXACT/HIGH site best keeps its normal docs-search continuation. Search can
initiate ordinary backend preparation for admitted sites; resolution does not
claim that a crawl is queued or preparing. Identity, confidence and candidate
order remain unchanged, with no substitution of another product. For available
evidence, positive counts render when supplied; missing counts produce no
placeholder. Available package and repository code renders as an indexed
snapshot at that identity's scope, with a file count in parentheses when
present. Unavailable package docs/code and repository code evidence remain
omitted even when a recorded count is present. Resolver readiness does not
determine whether a later docs or code command can follow up. Structurally
inapplicable evidence dimensions are also omitted. `targetsTruncated` produces
one note that additional related targets were omitted and direct matches are
complete.
The backend bounds the complete presentation list to 40 entries: up to 20 ranked
direct matches, 12 additional protected matches, and 8 related targets. CLI and
MCP text render that complete bounded list; only backend `targetsTruncated`
signals omitted relations.

Default text omits lexical similarity. `--verbose` renders nullable backend
`nameSimilarity` as a whole percentage on each applicable target and adds one
qualification: it is coarse lexical support, not a client ranking rule.
Candidate order follows broader backend policy and the client never reranks by
similarity. Local MCP text follows the same contract with `verbose: true`;
explicit `false` is equivalent to the default. JSON always preserves the numeric
fraction when present.

The shared CLI/local-MCP request boundary rejects an already-canonical package
or GitHub repository target before the resolver service is called. Recognition
reuses the compact parser used by downstream code-navigation tools, including
registry-prefixed package targets and supported GitHub shorthand, host, URL,
and ref forms. The mapped `INVALID_ARGUMENT` guidance tells the caller to pass
that target directly to the next GitHits tool. Unprefixed human names such as
`@types/node`, punctuated names, and slash-separated names remain resolver
input.

Terminal and MCP compact text share one actionability rule. A best result is a
copyable/direct canonical next action only when it is non-ambiguous and has
`EXACT` or `HIGH` confidence. All non-empty terminal lists use the neutral
`Targets:` heading. Non-ambiguous `MEDIUM` and `LOW` results still require the
caller to narrow the name or filters, or choose a canonical target explicitly;
the confidence tag and next-action guidance carry that policy. Ambiguous results
retain their existing choose-or-narrow guidance and literal `<target>`
placeholder. Empty results ask for corrected spelling or adjusted
registry filters; query, preferred-kind, and intent hints are ranking-only and
cannot create targets. No targets is a valid JSON/text result but exits 1
because the command did not resolve a target. The backend guarantees that
`best` is absent only when there are no candidates, so the terminal no-result
message and exit status key off `best`.

`--registry` accepts a comma-separated package-registry list, constrains package
candidates only, and leaves repository candidates eligible. The command help
enumerates every accepted value.
`--prefer-kind package|repository` is a soft preference, not a filter.
`--intent-hint` is repeatable. `--limit` controls direct ranked matches from
1-20 (default 8); protected exact-name and related targets can be additional.
`--query` and
`--intent-hint` are sent to the service as ranking context. They rank retrieved
candidates and do not expand candidate retrieval, and must not contain
credentials, personal data, private code, or proprietary content. Terminal
errors sanitize untrusted service and option text while JSON errors preserve
the structured value through JSON escaping.

`--json` keeps the stable compact diagnostic envelope
`{best?, ambiguous, ambiguousReason?, candidates, protectedMatches}` and adds
root `targetsTruncated`. The `candidates` array now contains the backend-ordered
presentation targets once. Every entry has `direct`; grouped entries have
`groupKey`; counts and license are included when present. Direct entries retain
the existing flattened confidence, alias, tier, and score fields from their
non-null `match`; relation-only entries omit those fields. Nullable
`nameSimilarity` is preserved as the backend's numeric fraction when present
and omitted when null. The client does not select, parse, or project the
backend's ranking `reason`. Array position
is presentation-group order, not pure rank order. Optional nulls are omitted,
zero counts are preserved, and enum values are lowercase. CLI JSON and MCP JSON
use the same payload builder and remain deeply equal. Errors use the standard
JSON envelope on stderr with clean stdout.

Terminal and local MCP text omit `CLEAR` and `NOT_APPLICABLE` decisions. They
render concise warnings only for affected, uncertain, unsupported, or blocking
unavailable evidence; terminal warnings are red. Reference-only best/protected
entries never synthesize or reorder presentation targets. A best reference
missing its matching presentation target remains non-actionable.
The backend contract guarantees every direct ranked and protected match is in
`targets`; GitHits relies on that superset so text, JSON, and MCP all consume the
same ordered list rather than reconstructing missing references client-side.
Affected and uncertain warnings link every returned status-relevant advisory at
`https://osv.dev/vulnerability/<percent-encoded-osv-id>`. Uncertain warnings also
summarize the backend classification reasons; truncated evidence reports the
number of omitted advisories. The warning never restores a normal cross-tool
handoff.
`CLEAR` means only that no persisted active MAL evidence affects the displayed
latest version; it is not a vulnerability-free claim. `AFFECTED` means active
malicious evidence affects that version. `UNKNOWN` means active malicious
evidence exists but the displayed version or ranges cannot be classified
reliably. `NOT_APPLICABLE` is the non-package state. Direct continuation requires
the existing non-ambiguous `EXACT`/`HIGH` identity decision and a matching
target, located by both kind and canonical key, whose status is exactly `CLEAR`
or `NOT_APPLICABLE`. Affected, unknown,
missing, and unrecognized future values fail closed and emit no normal cross-tool
next action. A relation-only affected or unknown package still renders its
member-local warning but cannot block an otherwise actionable matched best
target. Aggregate ambiguity checks consider direct targets only. Ranking,
relations, presentation order, and filtering remain backend-owned.

Human text renders package `codeAvailable` as `indexed package snapshot` and
repository `codeAvailable` as `indexed repository snapshot`. Package evidence
means some certified package artifact is indexed; it does not establish exact
latest-version readiness. Repository evidence likewise does not establish exact
ref readiness. Code commands independently establish whether they can resolve
and serve a commit SHA; compact resolver text does not add a trailing readiness
disclaimer or render negative availability labels.

The command and MCP tool share `ResolveTargetService`. Its GraphQL selection
keeps `best` and `protectedMatches` to `kind`, `canonicalKey`, `searchTarget`, and `confidence`;
one ordered `targets` selection always includes compact identity, replay address, presentation,
security, grouping, count, and license fields, while JSON-only identity and
detailed `match` fields remain conditional. Because the grouped target type does
not expose lexical evidence, one conditional legacy `candidates` sidecar is
limited to `canonicalKey` and nullable `nameSimilarity`; it is selected only for
verbose text or JSON. The client joins it to direct target matches by canonical
identity without reordering. Default text omits the entire sidecar. No other
legacy candidate fields or per-target follow-ups are requested. The malicious-content
decision and bounded evidence remain compact fields because every text surface
consumes them. Detailed ranking `reason` is deliberately not selected. This
keeps the operation below production's GraphQL complexity limit while
preserving all fields consumed by each output mode. The CLI deliberately does
not select expensive per-target `inspection` metadata. HTTP, transport,
GraphQL, auth refresh, and client-version error classification are shared with
the package intelligence service. The shared GraphQL classifier treats the backend's
documented `AUTHENTICATION_REQUIRED` code and the legacy `UNAUTHORIZED` code as
server-auth failures, so both enter the normal token-refresh and `AUTH_REQUIRED`
error path.

Selecting `nameSimilarity` while retaining detailed-only `reason` made the
production operation complexity 517 against the limit of 500. The client does
not consume backend rationale, so removing the `reason` selection and projection
restored verbose/JSON operation without a second query or weaker evidence.
Default text additionally skips the similarity sidecar. Authenticated production
CLI smoke and direct MCP production replay cover both selection modes.

#### Standalone-site target kind

`ResolveTargetKind` includes `SITE`, `--prefer-kind site` maps to it, and the
terminal/JSON formatters render a `site` target whose canonical key parses
straight back into `search --in`, closing the resolve-then-search loop for
standalone documentation sites.

`resolveTarget` returns `SITE` targets for standalone documentation sites.
Without `KNOWN_KIND_VALUES` carrying `site`, those targets would render with
the unknown-kind `target` label. Site targets report current documentation
readiness through `docsAvailable`; terminal output shows available docs
evidence or `docs: crawled on demand`, without code, stars, or
downloads. `--prefer-kind site` is a soft ranking preference rather than a
filter, matching the package/repository kind contract.

The default CLI help, stable `resolve_target` description/schema, and stable
routing guide advertise the site kind. Cross-tool guidance
routes a selected `site:` candidate to `search` with `source:"docs"`, then to
`read`; already-canonical `site:<host[/path]>` targets skip resolution.

#### GA promotion and historical dogfood evidence

The user accepted current production quality for GA on 2026-10-06. `resolve`
and `resolve_target` are now default CLI/public-package surfaces; hosted
availability follows released-package adoption and deployment. The earlier
dogfood-only gates below are historical and superseded by that decision.
See [target resolution](resolve-target.md) for current contracts and rollout.

The command initially shipped as a dogfood surface. The initial 36-case production audit
selected the expected package in 25 cases. After backend ranking work, a
113-case dev audit across all 12 supported registries matched 102 exact
expectations; ten actionable population, alias, or current-module ranking gaps
and one explicit family ambiguity were recorded in the backend relevance
corpus. Those findings do not block landing the CLI dogfood surface. The earlier
`guava` and `symfony/framework-bundle` mismatches now resolve correctly on dev.

The original command was config-gated. Enabling `[experimental] tools = true`
exposed `resolve` and the local MCP adapter; disabled calls reported the config
path and enable snippet. This opt-in requirement is removed by GA. Compact text,
JSON contract, privacy guidance, and structured error mapping reuse the shared
resolver request/service contracts. Resolver guidance is now part of the stable
routing guide.

The initial remote/public MCP and Agent Skill promotion proposal called for
additional corpus, ambiguity, volume and popularity evidence. The 2026-10-06
launch decision supersedes those extra gates; no load test or linked-repository
popularity requirement is inferred from the GA promotion. The reduced query has been
validated below production's GraphQL complexity limit; roughly 50 dogfood calls
completed without protocol, schema, complexity, or rate-limit errors, but that
is not a volume test. Combined MCP quick-start guidance, smoke coverage, and Claude and
Codex evaluations are completed later in this phase.

This increment exceeded its original rough 1,500-line review threshold under an
explicit 2026-08-10 exception: most of the delta is isolated tests and durable
documentation, while splitting the service and CLI contracts would create
dependent review slices. The exception does not extend to the repository-wide
terminal sanitization work retained in its separate plan.

### Proxy Support

CLI-originated HTTP traffic uses `src/services/proxy-fetch.ts`. This includes OAuth discovery, client registration, token exchange/refresh, REST API calls, code/package service calls, local MCP tool calls started through `githits mcp start`, and npm update checks. The fetch factory supports `HTTP_PROXY`, `HTTPS_PROXY`, and `NO_PROXY` plus lowercase aliases; lowercase values win when both cases are set, matching undici's env proxy precedence.

Native Node env proxy support is used only when the user explicitly opted in and the running Node version is known to support that opt-in. `NODE_USE_ENV_PROXY=1` is treated as native on Node `22.21.0+` and `24.0.0+`; `--use-env-proxy` / `NODE_OPTIONS=--use-env-proxy` is treated as native on Node `22.21.0+` and `24.5.0+`. Older or unknown versions use the fallback so the Node `20.18.1` floor remains supported.

Fallback proxy support uses the installed `undici` runtime dependency and per-request `ProxyAgent` dispatchers rather than mutating global fetch or the global dispatcher. Proxy URL validation and runtime proxy failures are sanitized before surfacing to CLI/MCP callers: credentials, path, query, and fragments are never printed. `doctor` remains presence/status-only for proxy environment variables.

`bun run smoke:proxy-node` builds the proxy fetch module and runs a Node process against local target/proxy servers. It verifies that fallback mode really sends HTTP traffic through a local proxy, that `NO_PROXY` bypasses it, and that proxy URL redaction stays intact.

### `githits pkg info`

```
githits pkg info npm:express
githits pkg info pypi:requests --verbose
githits pkg info crates:serde --json
githits pkg info npm:@types/node
githits pkg info --package npm:express@4.21.2 --package pypi:requests@2.32 --json
```

Use `<registry>:<name>[@<version>]`. Scoped npm names such as
`npm:@types/node@22.0.0` are supported. The registry resolves an exact
published version or a numeric prefix. Examples include
`githits pkg info npm:express@4.21.2` and `githits pkg info npm:express@4`.
Without a selector the backend's read policy chooses the default and may explain
a skipped registry latest. `cargo:` is an alias for `crates:`. See
[registry input aliases](package-registry-aliases.md).

When mapped, the overview shows upstream security support for the selected
release near its name, including the end date and source. An end date can
be disputed or stale. Registry notices are separate. Read
`results[].info.lifecycle.upstreamSupport` in JSON. Missing evidence makes
no claim about support or about which runtime a project uses.

Compact output covers the selected release's publication date, license evidence,
lifecycle and vulnerability assessment, and package-wide description, adoption,
repository popularity and native advisory history. A historical selection
shows the observed registry latest separately. The Vulnerabilities
field says how many advisories affect that release (`4 affect this version`,
`None known to affect this version`, or `None confirmed ...` when the check is
incomplete), adds `; GitHits is still checking` while a check of the whole
release runs, and `All versions:` counts those of the package itself, without
bundled components.
The full package-wide advisory report is available through
`githits pkg vulns <registry>:<name> --scope all`.

`--verbose` adds GitHub activity, the published-version count, the download
refresh date, native advisory history rows and lifecycle sources. Unpinned
overviews add up to three recent change summaries through the selected bound.
An explicit selection adds the exact release's notes summary when available.

JSON always contains an ordered `results` array, including for a positional
lookup. Each position carries `target` and `info` for a resolved release, or
`target`, `error`, `code`, `retryable` and any `details` for a failed lookup.
Scripts that read a flat overview should use `results[0].info`. The `info`
object separates `requestedVersion`, resolved `version` and `latestVersion`.
It includes release license provenance, selected-release affectedness in
`vulnerabilities`, and package-wide `advisoryHistory`. `--verbose` adds full
publisher lifecycle explanations and sources. Nullable metadata failures
can accompany a usable release in `fieldErrors`. A confirmed version miss
has `VERSION_NOT_FOUND` and retains available version suggestions.

Use one to 30 `--package` flags for a batch. Each entry selects its own
release. Batch text shows a numbered, registry-qualified release heading and
the registry latest when available. Batch text and JSON preserve duplicates.
When advisory checks are incomplete, the overview includes their reported
coverage gaps and next steps. Text gives one `pkg vulns` command for the exact
resolved release when advisories affect it (`Advisories and fixes:`), and the
`--verbose` one when bundled advisories are undecided (`Reasons and IDs:`).

Results stay on stdout. The CLI exits 1 if any target fails or any evidence
source is throttled. Other nullable evidence errors leave the resolved release
usable. Request-wide failures use the usual stderr error envelope. Run
`bun run smoke:pkg-info-batch --cli-entry dist/cli.js` after the build to check
CLI and MCP package info against a local GraphQL fixture.

**Troubleshooting.** `GITHITS_DEBUG=pkg-intel` emits PII-safe classified-error diagnostics (area, event, code, error class, detail keys). Use `GITHITS_DEBUG=*` to enable all non-sensitive package/source diagnostics.

### `githits vulns`

```bash
githits vulns CVE-2026-26996 GHSA-3ppc-4f35-3m26
githits vulns CVE-2026-26996 --verbose
githits vulns CVE-2026-26996 --json
```

Looks up advisory IDs across publishers and packages with source-attributed affected ranges and
source-reported fixes. Exact source records and imported local associations remain
separate; related CVE/GHSA records can contain different evidence. Package identity,
alias membership, grouping and range derivation belong to the GitHits backend. The CLI never
parses descriptions to guess packages. Unsupported ecosystems retain their names
and a null registry. Withdrawn evidence remains visible and marked.

Compact text leads with the requested advisory ID, attributed numeric CVSS when
available, resolved summary, package count and any partial cause. A differing
served ID is labelled explicitly. Sources distinguish verified aliases from
related records; synthetic severity-label numbers are omitted from text and
JSON. Healthy coverage and generic follow-ups/disclaimers add no footer. Package
blocks include registry links, backend-normalized affected spans and
source-reported fixes. The default shows up to ten spans, with explicit omitted
counts when truncated; --verbose retains full raw expressions without expanding
them into default JSON. A single equivalent source appears beside the heading;
multiple, unverified or verbose sources use numbered references on package
evidence; withdrawal/malicious markers also appear beside those refs. Null
ranges/fixes mean unknown, while empty arrays mean none reported. Unevaluable
source expressions are explicitly labelled, not treated as affected/safe
versions.

Package blocks also show affected versions as reported by each publisher, with
attribution and links to the original advisories. These are publisher statements;
use `githits pkg vulns '<target>@<installed-version>'` to assess an installed
release. Both JSON modes preserve them under optional
`packages[].publisherClaims: { entries, truncated }`, alongside existing package
evidence. Each entry retains `originalId`, `sourcePublisher`, `url` and nullable
`affected` detail, including raw version rules, bounds and ordered status changes.
Null detail means the original detail is unavailable; an empty entries list means
no claims were returned, subject to diagnostics. An absent field means the server
did not supply it. Truncation can mean omitted originals or unavailable detail.
Compact text gives an attributed version summary such as
`CVE List: affected >=0.2.0 <0.2.1` and points to `--verbose` for additional
rules and status changes. Verbose text shows all returned claims, rules and
changes. JSON retains the complete returned claim detail in either mode.

`affectedRanges` and `sourceFixVersions` are independent source lists, not index-aligned; a range
boundary is not necessarily a fix. `--json` emits actionable packages, shared `sources`, zero-based `sourceIndexes`,
coverage and ordered diagnostics/recovery actions. It omits source prose, transport
objects and cursors by default. This replaces the initial unreleased raw lookup
shape. `--verbose` adds original source detail to either text or JSON: aliases,
dates, vectors, references, normalization changes and original affected/Git events.
Verbose text orders affected spans (including retained raw expressions),
explicit version/tag labels and fix lists naturally without changing JSON or Git
event order. Complete backend-normalized package ranges replace redundant
raw-expression inventories; missing/truncated/unsupported evidence retains its
raw detail.
It never sorts commit hashes, calls a limit/lastAffected boundary a fix, or converts
a CVSS vector into a score. Source fixes remain unverified. Use
`githits pkg vulns '<target>@<installed-version>'` for known package targets; Go
mappings require identifying their module or Go release from the package link.

Inputs are trimmed and case-preserving, with 1–512 UTF-8 bytes and no embedded
whitespace, control or format characters. Input order and duplicates survive.
Invalid IDs produce per-input errors while other valid IDs run. Alias resolution
is exact-first and backend-owned; requested and served IDs are shown separately.

Canonical `advisoryResult` identifies the resolved advisory and attributed
publications. Matching project records move into those publications; unmatched or
differing observations remain in `githubProjectRecords`. Verbose OSV publications
may use `detailsRef: "advisory"` for matching full source detail. This is a breaking
JSON migration; package source indexes retain their meaning. Text leads with the
canonical summary, publisher links and packages, then bounded source previews.
Use `--verbose --json` for complete returned prose and original declarations. See
[the advisory contract](advisory-lookup.md#canonical-publisher-outcome).

Coverage describes independent live-source/local-corpus acquisition, not worldwide
completeness. Checked empty mappings with an available source are successful,
but never prove non-affectedness. Canonical FOUND/HISTORICAL succeeds despite an
independent OSV NOT_FOUND or ambiguous alias; JSON keeps the source diagnostic.
Other source/local acquisition, optional display and
continuation failures retain usable evidence, mark partial/error and exit nonzero.
An ambiguous source retains candidate IDs/truncation. A missing source plus failed
local acquisition is an upstream failure, not NOT_FOUND. Auth/terms/access failures
stop further protected requests; later inputs explicitly report notAttempted.

The [lookup implementation contract](./advisory-lookup.md) defines JSON,
field selection, partial-envelope handling and continuation.

### `githits pkg vulns`

The npm CLI shows registry warnings and reports the end of upstream security
support before advisory rows, even when no findings match. Use `--verbose`
for support sources and observation dates or `--json` for `lifecycle`. Missing
support evidence makes no health claim. Lifecycle does not change exit status.
See [selected release lifecycle](package-vulnerability-assessments.md#selected-release-lifecycle).

#### Check multiple releases

Pass 2 to 30 exact `registry:name@version` arguments. A short version must
identify a published release. Batches never select a newer prefix match.

```sh
githits pkg vulns npm:express@4.18.2 npm:lodash@4.17.21
githits pkg vulns 'vcpkg:openssl@3.6.1#0' npm:undici@6.29.2 --json
```

Each position costs one lookup, including duplicates. Results follow input
order and include direct findings, bundled component summaries and upgrade
guidance. Use `--verbose` for aliases and coverage details or `--json` for
structured results. Run a single package for filters, detailed bundled
evidence, `--details` or `--transitive`.

Text shows the inspected version when it differs from your request.
In JSON, `results[].target` keeps your input and `assessment.version` identifies
the inspected release, including any port revision. A null version means
the release is unconfirmed. An incomplete assessment with zero findings
does not establish that the release is unaffected. A failed lookup returns
an error in its position and sets exit status 1. Other results stay on stdout.
When a missing version has published alternatives, `details.availablePackageVersions`
lists them in service order. The suggested command retries only that package
so you avoid paying for successful lookups again.

#### Check a single package with the published npm CLI

Full current OSV source Markdown is available with
`githits pkg vulns <spec> --details` for selected direct rows, or
`githits vulns <advisory-id> --verbose --json` for one advisory report and original
affected evidence. Add `--json` for complete normalized Markdown and typed source
metadata. Compact versioned package text cites a primary publication per finding when available and offers `--details` and `pkg upgrade-review`. Expanded reports can also offer a standalone OSV lookup. With only dependency findings it links to a concrete dependency ID instead. Advisory lookup omits routine verbose footers; clipped source previews name `--verbose --json`. Package `--verbose` and `--json` alone do not add live source reads.

```
githits pkg vulns npm:express
githits pkg vulns npm:express@4.17.0
githits pkg vulns pypi:requests --severity high
githits pkg vulns crates:serde --json
githits pkg vulns npm:minimatch --include-withdrawn --verbose
githits pkg vulns npm:express --scope non_affecting
githits pkg vulns npm:express@4.17.1 --transitive
githits pkg vulns pypi:torchvision@0.20.1 --transitive --scope unknown
```

Lists known CVE / OSV advisories for a package: severity, affected version
ranges, fix versions, and upgrade targets. CLI text shows every selected direct
and transitive advisory row. `--verbose` adds aliases, dates where relevant,
malicious-advisory markers, and complete range/fix evidence without changing row
completeness. `--json` emits structured assessment data; combine it with `--details` for source reports. MCP compact and
verbose text show the same rows; only the service's 500-row dependency-list
maximum can leave dependency rows out, and the text says so. Malicious-package advisories (supply-chain attacks flagged by OSV)
surface in a separate `MALWARE` bucket that sorts above all CVE advisories.

`--transitive` is an explicit opt-in for npm-audit-style evidence about
vulnerabilities affecting dependency versions resolved in the package graph. It
adds graph-analysis cost and is separate from package-wide advisory history.
Without it, the command remains direct-only. `--severity` and `--scope` apply
to both direct and transitive evidence. `--scope all` includes non-affecting
and unknown advisories for dependency packages as well as advisories affecting
their resolved versions. `--scope unknown` lists advisories whose effect could
not be determined, including unknown-only dependency packages, with human
reasons. When unknowns exist, affected/non-affecting output adds a count
reconciliation and an unknown-scope hint. `--include-withdrawn` applies only to
direct package rows; transitive withdrawn advisories remain excluded.

Transitive `--json` output adds a complete `transitive` object with
`scope: "resolved_dependencies"`, `advisoryScope`,
`withdrawnAdvisoriesIncluded: false`, and a numeric summary containing
`totalPackagesAnalyzed`, selected `packageCount` / `occurrenceCount`, and complete
`affectedCount` / `nonAffectingCount` / `unknownCount` / `totalCount`, including
zeros. Optional `bySeverity` partitions all selected occurrence rows. Each
`packages[]` row includes resolved versions, explicit affectedness, matched
ranges and all higher-fix candidates. New package count fields omit zeros and
the selected count implied by `occurrenceCount`; `totalCount` is never emitted.
Under `all`, package count fields are omitted. Existing occurrence fields keep
their published shape, including empty matched-range and fix arrays.

The severity partition is not affected-only under `all`, `unknown` or
`non_affecting`. False `affectsResolvedVersion` means no confirmed match;
assessment status distinguishes unknown from confirmed non-affecting. JSON
omits implied statuses and empty reason arrays while retaining uncertainty and
nonempty raw reasons. See [assessment contracts](package-vulnerability-assessments.md).
Occurrence-specific `matchedAffectedVersionRanges` and
`fixVersionsAboveResolved` stay distinct from optional advisory-wide
`affectedRanges` and `fixedIn`; the latter are omitted when unavailable.
The service performs one field-minimal query after direct pagination using the
resolved root version and fails closed on malformed identity/count/fix evidence;
there is no graph payload, occurrence cap, or partial direct-only fallback.
CLI and MCP compact text render every selected transitive row; there is no
advisory-row cap, and verbose text adds detail. A compact affected transitive row is the headline (severity,
`package@version`, ID, citation marker, then `fix <nearest>` or, without a
higher fix, `affected <ranges>, no fix reported`) and the title; when that
headline does not fit, the `matched` and `nearest fix` rows stay. For transitive verbose text, detail labels align beneath
the package coordinate. Affected rows show `matched`, `nearest fix`, and only
non-redundant `higher fixes`, then verbose aliases. Non-affecting verbose rows show
advisory-wide `advisory ranges`, `advisory fixes`, and aliases without implying
that the resolved version is affected. MCP `include_transitive: true` and CLI
`--transitive` share this JSON contract.

Compact text and affected-only verbose text request only the field-minimal
transitive audit. Advisory-wide range/fix arrays are conditionally selected for
non-affecting/all-scope verbose text or JSON and are validated and preserved at
that boundary.

**Package spec.** `<registry>:<name>[@<version>]`. `pkg vulns` supports `@<version>` to inspect older pinned releases. Supported registries include `npm`, `pypi`, `hex`, `crates`, `nuget`, `maven`, `vcpkg`, `packagist`, `rubygems`, `go`, `swift`, and `pub`. Zig is rejected client-side. Swift accepts `v`-prefixed release tags because SwiftPM packages commonly publish them.

For vcpkg, quote exact port revisions such as `githits pkg vulns 'vcpkg:openssl@3.6.1#2'`. The version goes to the backend with its revision suffix. A bare version and an omitted version also work. vcpkg advisory coverage is partial and transitive vulnerability analysis is unavailable for vcpkg.

**Filtering and scope.** `--severity low|medium|high|critical` maps to a CVSS float threshold (`low=0.1, medium=4, high=7, critical=9`) and is applied by the service. The returned `summary.total` always means advisories affecting the inspected version. Advisory rows default to `--scope affected`; use `--scope non_affecting` for non-affecting package advisories that do not affect the inspected version, `--scope disputed` for the non-affecting advisories a package source says affect it (direct rows only), or `--scope all` for affected + non-affecting + unknown rows. Active filters and non-default scope are echoed in text and under top-level JSON `filter`. `--include-withdrawn` includes retracted advisories. Withdrawn package advisory rows sort below active ones and display `[withdrawn]` even when color is off. Advisory, bundled-advisory and dependency titles always take their own indented row beneath the advisory metadata, wrapped to the terminal width, so rows scan the same at any width. Detail rows such as `fixed in`, `matched` and `aliases` wrap under their value column and break only between list items.

**No direct findings.** The default report scopes the result to known direct advisories. A versioned check cites one example from up to three exclusions, preferring a source-reported fix matching this version. Verbose mode expands the sample. The release report shows local corpus results and scoped refresh times when supplied. Older endpoints leave coverage and freshness unknown. Unknown, unsupported and missing assessments retain their uncertainty. Use `--scope non_affecting` to list excluded advisories. Filtered results apply only to the requested filter.

**Version validation.** `pkg vulns` accepts exact Go versions with or without their canonical lowercase `v` and sends the backend the `v`-prefixed form. Tag-style inputs such as npm `@v4.18.0` remain rejected client-side with `INVALID_ARGUMENT` for other registries except Swift.

**Malware marker.** Advisories with `isMalicious: true` render with a red/bold `MALWARE` column (optionally combined as `MALWARE | critical` when both flags exist). The opening counts them first, as `1 malware, 2 critical, ...`. Buckets partition every returned advisory: `malware + critical + high + medium + low + unrated = advisories.length`, which equals `summary.total` when the upstream count and list stay consistent. Non-malicious advisories without a CVSS score bucket under `unrated` so the counts add up to the total (common for PyPI / Rust advisories where CVSS may be absent).

**Affected-range truncation (terminal-width aware).** The `affected` detail row under each advisory caps at 4 ranges on narrow terminals (≤119 cols), 6 on standard-wide (120–159 cols), and 8 on ultrawide (≥160 cols). The remainder collapses into a dim `... (+N more; use -v)` hint. Verbose mode (`-v`) shows every range. Verbose JSON retains all ranges supplied by the backend.

**Matched ranges.** Default version checks lead with the matched ranges. In expanded text, affecting direct rows show backend-provided `matchedAffectedVersionRanges` as `matched` when it differs from the complete advisory-wide affected list or that list is truncated. Identical full lists are not repeated. The client does not evaluate versions or ranges.

**Unrated severity column.** Advisories with no CVSS score (common on RUSTSEC / PYSEC upstreams) render with a dim `unrated` label in the severity column rather than an empty gutter, matching the severity counts of the opening. They sort below banded advisories within the active bucket.

**Placeholder summary stripping.** When the upstream advisory feed returns the literal string `No summary available` (an OSV convention), both the JSON envelope and the terminal row drop the field entirely — absence of `summary` is the signal, and the advisory row is shorter as a result.

**Upgrade-path ordering.** `upgradePaths` keep the backend's order in text and JSON: newer versions ascending, then older ones, as in `Upgrade to 4.5.0 or 4.19.2 fixes all 4 advisories.` `upgradePathDetails` gives each version's direction, prerelease status, publication check and, for a different build of the release an advisory names, that release's version (`sourceNamedVersion`) in the same order. The backend verified each one as not affected; see "Fix evidence" in `package-vulnerability-assessments.md` for what that covers. Display order does not establish upgrade suitability or minimum churn; per-advisory `fixed in` remains source-reported evidence.

**Output envelope.** `{registry, name, version, requestedVersion?, filter?, summary: {scope, total, affected?, bySeverity?, samplePublishers?, nonAffectingExamples?, latestAdvisoryModifiedAt?, corpusChecks?, coverageGapCounts?, coverageNextSteps?, sourceCoverage?, feedFreshness?}, advisories?, upgradePaths?, upgradePathDetails?, upgradePathsStatus?}`. `filter` echoes only explicit caller filters and non-default advisory scope. Compact exclusions use `matchingFix` only for an exact match to the inspected version. Each direct advisory: `{id?, advisoryUrl?, sourcePublisher?, sourceId?, aliases?, summary?, severity?, severityLabel?, affectedRanges?, affectsInspectedVersion?, matchedAffectedVersionRanges?, fixedIn?, fixEvidence?, publishedAt?, modifiedAt?, withdrawnAt?, isMalicious?}`. Transitive occurrences additionally use optional advisory-wide `affectedRanges` and `fixedIn`, while required `matchedAffectedVersionRanges` and `fixVersionsAboveResolved` remain occurrence-specific evidence. `modifiedAt` included only when it differs from `publishedAt`. `isMalicious` included only when `true`.

**Exit codes.** 0 on success including zero-vulns; 1 on any error. Under `--json`, the error envelope is written to **stderr**.

**Troubleshooting.** Same debug areas as `pkg info`.

### `githits pkg deps`

```
githits pkg deps npm:express
githits pkg deps npm:express --lifecycle all
githits pkg deps crates:tokio --lifecycle optional
githits pkg deps npm:express --lifecycle runtime,development
githits pkg deps npm:express --depth 2
githits pkg deps npm:express --issues
githits pkg deps npm:express --issues --depth 2
githits pkg deps npm:express --issues --verbose
githits pkg deps npm:express --json
githits pkg deps npm:express --issues --json
```

Analyses dependencies for a package on npm, PyPI, Hex, Crates, NuGet, Maven, Zig, vcpkg, Packagist, RubyGems, Go, Swift, or Pub. Default terminal output is a flat list of direct runtime dependencies with a hint summarising hidden groups. `--issues` is an explicit opt-in for deprecated, outdated, duplicate, and conflict analysis across the resolved dependency graph; it does not expose the ordinary transitive block unless `--depth` is also supplied.

**Package spec.** `<registry>:<name>[@<version>]`. `@<version>` is accepted (same as `pkg vulns`); defaults to latest. Exact Go versions may include or omit their canonical lowercase `v`; the backend always receives the `v`-prefixed form. Tag-style inputs such as `@v4.18.0` are rejected client-side with `INVALID_ARGUMENT` for other registries except Swift, where `v`-prefixed release tags are accepted. All 13 known registries are supported: `npm`, `pypi`, `hex`, `crates`, `nuget`, `maven`, `zig`, `vcpkg`, `packagist`, `rubygems`, `go`, `swift`, and `pub`.

**Two views.** The default runtime view renders a labelled `Runtime dependencies:` list from `dependencies.direct` — the flat answer to "what does this pull in?". The structured groups view (`--lifecycle all` or a concrete non-runtime lifecycle) renders a labelled `Dependency groups:` block and preserves registry-specific condition metadata (PyPI extras, Crates features). Dev / peer / build / optional deps live only in the groups view — the wire's `direct[]` is always runtime-only. The groups view does not repeat the resolved runtime list above the group block; runtime group rows include resolved versions when available.

**Lifecycle filter.** `-l, --lifecycle <phases>` accepts a comma-separated list of canonical lowercase tokens (`runtime`, `development`, `build`, `peer`, `optional`). Uppercase and whitespace are tolerated. The filter only affects `dependencyGroups`; `direct[]` and `transitive[]` are returned regardless. Unknown tokens are rejected with `INVALID_ARGUMENT` and the canonical list.

**Groups view (`--lifecycle all` or a concrete non-runtime lifecycle).** Headings collapse to `name` when `conditionType === "always"` (e.g. `runtime`, `development`). Feature / TFM groups render `name (lifecycle, conditionType[: conditionValue])` — `conditionValue` is omitted when it equals `name` (the common case on Crates features and PyPI extras). Within each group, entries sort alphabetically. Duplicate `{name, constraint}` tuples inside a group collapse in the terminal for scannability; the JSON envelope preserves every duplicate the backend emitted.

**Transitive view (`--depth <n>`).** Replaces the runtime list with a labelled `Transitive packages:` block containing the unique transitive closure up to the requested depth (alphabetical, `name@version`, one per line). Summary row carries the aggregate counts + conflict / cycle counts and `(max depth N)`. `--depth <n>` is both the transitive-output request and the traversal cap (1-10); omitting it shows direct dependencies only. With `--issues` and no depth, issue analysis still traverses the full resolved graph, but the ordinary `transitive` output remains omitted. `--issues --depth <n>` bounds issue analysis to that depth and includes the transitive block.

**Verbose (`--verbose`).** In both plain and transitive modes, each dep expands to a multi-line block: the first line is `name@version`, followed by indented `- <constraint> required by <importer>@<importer-version>, ...` bullets. Transitive packages and importers whose registry differs from the report header add a parenthesized namespace, such as `flutter@0.0.0 (flutter_sdk)`. Importers that share a constraint are collapsed onto one bullet with a comma-separated list. In plain mode each direct dep has exactly one importer (the root package itself); in transitive mode a popular leaf may list many importers grouped by constraint. Conflicts expand into a `Conflicts (N):` table (`name: range1, range2, ...`, one row per package) with importer requirement bullets; circular dependencies expand into a `Circular dependencies (N):` list (`a -> b -> a` chain). When `--issues` is selected, verbose output also renders every selected deprecated, outdated, duplicate, and issue-conflict row, including resolved versions, severity/reasons/latest evidence, and all conflict requirement importers. Compact issue output is bounded to three examples per category and three constraint groups/importers per conflict; when evidence is omitted, the CLI prints `Use --verbose for complete issue details.`.
Compact issue evidence also stays within the resolved terminal width, using ASCII `...` when a row or requirement must be shortened; any such omission uses the same hint. Verbose issue prose and requirement lists wrap at that width without dropping selected evidence. JSON remains lossless and is unaffected by terminal width.

**JSON envelope.** Preprocessed: `runtime.items[].version` surfaces the resolved version alongside the constraint. Under `--depth`, `transitive.packages[]` carries `{registry?, name, version?}` records by default; registry is retained only for an unambiguous exact graph identity, and is omitted with provenance when the graph is absent or the identity is ambiguous. `--verbose` opts each entry into an `importers[]` array with importer registry / name / version / constraint (roughly quadruples envelope size on heavy graphs, so it's off by default). `transitive.conflicts[]` and `transitive.circularDependencies[]` are typed (`{name, requiredVersions, requirements}` / `{cycle: string[]}`). The raw DAG itself is deliberately **not** in the envelope. With `--issues`, JSON adds an `issues` block containing `total`, `scope` (`{mode: "full"}` or `{mode: "depth_limited", maxDepth}`), and `deprecated`, `outdated`, `duplicates`, and `conflicts` category records with backend counts and complete item arrays. Registry fields use lowercase values, including backend graph namespaces; issue rows preserve names, versions, reasons, latest version, severity, and repository evidence. Issue and transitive conflicts preserve one `requirements` item per backend edge, with exact constraint/dependency type and complete importer/target identities; synthetic-root edges identify the inspected package with `root: true`. Issue analysis selects the companion graph internally, but raw graph nodes/edges and indices never appear in JSON.

**Output envelope.** `{registry, name, version, requestedVersion?, runtime?, groups?, transitive?, issues?, filter?}`. Data-first: the `runtime` block emits whenever the backend returned `dependencies.direct` (including `{count: 0, items: []}` for zero-dep packages); the `groups` block emits whenever the backend returned `dependencyGroups` (including `{items: []}` when a lifecycle filter matched nothing, so agents distinguish "backend has no groups concept" from "filter excluded everything"). Each group carries its members under `items` (matches the top-level `runtime.items` naming so dependency lists share one key throughout the envelope). `filter.lifecycles` echoes the canonicalised, deduplicated, display-order-sorted list the backend received — not the raw CSV input.

**Exit codes.** 0 on success including zero-dep packages; 1 on any error. Under `--json`, the error envelope is written to **stderr**.

**Troubleshooting.** Same debug areas as `pkg info` / `pkg vulns`.

### `githits pkg changelog`

```bash
githits pkg changelog npm:express                       # all parsed statements
githits pkg changelog npm:express@5.2.1                 # one selected release
githits pkg changelog npm:express@4.0.0..5.2.1           # start excluded, end included
githits pkg changelog npm:express --from 4.0.0
githits pkg changelog npm:express --to 4.18.0 --limit 5
githits pkg changelog npm:express --changes important   # action + should know
githits pkg changelog npm:express --changes actionable
githits pkg changelog npm:express --verbatim             # full original notes
githits pkg changelog npm:express --verbatim --json      # original bodies in JSON
githits pkg changelog npm:express --json                 # full statement evidence
githits pkg changelog pypi:requests --no-body --json      # lean timeline
```

Default output shows all parsed statements with available agent classifications,
including no-impact and unassessed units; no original-note previews. Source links
appear beside each release/source group. `--changes actionable|important|all`
filters statements before pagination; all is default. Every matching page is
retrieved. Pending and missing-note coverage stays visible; no package verdict.

`--verbatim` shows full original notes instead, skipping classification.
`--verbose` is a deprecated alias in text and JSON. `--no-body` skips parsing,
notes and classification and cannot combine with either original-note flag.
`--changes` is ignored outside statement mode. Default JSON omits raw bodies and
carries statements with uncut text and per-item provenance; use `--verbatim --json`
for original bodies. See [changelog evidence](pkg-changelog.md) for coverage,
projection, paging and compatibility details.

### `githits pkg upgrade-review`

```
githits pkg upgrade-review npm:express@5.0.0..5.2.1
githits pkg upgrade-review npm:express@5.0.0 --to 5.2.1
githits pkg upgrade-review --package npm:zod@4.3.6..4.4.3 --package npm:lint-staged@16.2.7..16.4.0
githits pkg upgrade-review npm:express@5.0.0 --to 5.2.1 --verbose
githits pkg upgrade-review npm:express@5.0.0 --to 5.2.1 --changes important
githits pkg upgrade-review npm:express@5.0.0 --to 5.2.1 --json
```

An upstream support warning compares current and target releases before
advisory detail. An unsupported target can still have zero known vulnerabilities.
See [release support](pkg-upgrade-review.md#release-support) for evidence and JSON.

Either version can be exact, `latest`, short or a wildcard. See
[version selectors](pkg-upgrade-review.md#version-selectors).

Use `..` for positional and repeatable `--package` ranges. The legacy `->`
delimiter is rejected with guidance to use `..`.

`--changes <view>` accepts `actionable`, `important`, or `all`. Omitted or blank
input selects `focused`, which excludes only classified `NO_IMPACT` statements.
`actionable` selects `MUST_ACT`, including uncertain labels; `important` selects
`MUST_ACT` and `SHOULD_KNOW`; `all` includes every parsed statement, including
no-impact, null-classification, and oversized units. This upgrade-review default
is focused; standalone `pkg changelog` still defaults to all parsed statements.

Text and `--json` default to compact comparisons. One pair previews up to
two matching statements. Batches show matching counts and rank by confident
actions across the full range. JSON retains input order. For complete selected
items and evidence, add `--verbose` to `--json`. See the
[summary fields and migration](pkg-upgrade-review.md#compact-json-for-triage).

One aggregate request covers up to 30 packages, including all matching
statement evidence for detailed reports. See [Upgrade review](pkg-upgrade-review.md)
for the projections and backend requirements.

Single-package and verbose batch reports show identity, security, deprecation,
Changes, compatibility, dependencies, dependency issues, and unknown evidence.
Empty optional groups are omitted, but a returned zero-valued dependency
comparison remains visible. CLI and MCP text omit missing deprecation metadata.
Missing target security assessments remain visible in the security comparison.
The formatter reports evidence and makes no approval or safety decision.

Detailed Changes output renders all matching statements
as source-ordered bullets with nearby source links and context. Known and
kindless tiers use bracketed tags; ambiguous labels are marked uncertain. It
has no tier headings, global numbered reference table, or duplicate sampled-note
previews.
Whole-range action/know counts separate uncertain labels and batch ranking uses
confident totals, so filters do not change counters or package order. Coverage
retains classified, not-assessed, without-notes, no-impact, oversize, and
unparseable totals, plus rerun guidance for pending classification. Quotes are
evidence, not a compatibility verdict.

`--verbose` expands quotes to their backend-bounded text and adds full batch,
security, and dependency detail. JSON includes uncut `fullText` when distinct from text, source
positions, and classification provenance. Upgrade JSON replaces `changelog.riskItems` with
`changelog.statements`, including the effective `selection` in detailed
results; `riskCoverage.itemsOmitted` is removed. `--json` and MCP
`format: "json"` share this compact machine surface. `text-v1` remains an
in-place evolving presentation, not a byte-stable prose contract. See
[Upgrade review](pkg-upgrade-review.md) for evidence.

The shared formatter wraps free prose to the caller width (minimum 20 columns).
The CLI passes `process.stdout.columns` and enables ANSI only when supported;
MCP disables ANSI and uses the 80-column default. Outcome and section headings
are bold, package identity is bold cyan, and yellow is limited to compact
attention summaries and labels. Action tags are red, should-know tags yellow,
and uncertain tags muted. Detail
prose and locators remain plain. Color never carries information that is absent
from the words. Formatter-authored punctuation stays ASCII while backend
Unicode is preserved. Statement URLs accompany their own quotes, independently
of the release-entry details. `--json` remains the structured, lossless machine
surface and is shared with MCP
`format: "json"`; `text-v1` is an in-place evolving presentation, not a
byte-stable prose contract.

**Troubleshooting.** Same debug areas as the rest of the `pkg` family.

### `githits docs list`

```
githits docs list npm:express
githits docs list npm:express --limit 20
githits docs list npm:express --json
```

Lists hosted/crawled and repository-backed documentation pages for a package. Each row includes the compatible page ID, a source badge, any distinct provenance, and a shell-quoted `read` command using the emitted `docsReadTarget`. Hosted/crawled HTTP(S) targets address mutable current content; no docpack or page-row identifier is a stable snapshot address. Repository targets remain snapshot-addressed. JSON retains all three locator roles and includes repo URL / git ref / file path for repository-backed docs so callers can follow up with `code read` when source context is needed.

The response also retains the backend's exact `codeIndexState`. `PENDING` and `INDEXING` empty results are rendered as preparation still in progress with a replayable `docs list` action, never as “No documentation pages found.” `PROVISIONAL` results keep and render every available page while clearly marking that indexing continues. CLI `--json` and MCP `format: "json"` share the same lifecycle-bearing envelope.

**Version validation.** Exact Go versions may include or omit their canonical lowercase `v`; the backend always receives the `v`-prefixed form. Unlike the package-analysis commands, `docs list` preserves its existing pass-through for other registries' version strings, including a leading `v`, so their backend validation behavior does not change. Swift package-name normalization remains separate.

**Pagination.** `--limit <n>` accepts 1-500. When `hasMore` is true, pass the returned `nextCursor` to `--after`.

**Output envelope.** `{registry, name, version?, pages, total?, hasMore, nextCursor?, stale?, filter?}`. Each page has `{docsReadTarget, pageId, title, sourceKind, sourceUrl?, linkName?, repoUrl?, gitRef?, filePath?, lastUpdatedAt?}`.

**Troubleshooting.** Same debug areas as the `pkg` family.

### `githits docs read` (deprecated alias)

Prefer `githits read <target>`; this alias retains its output and options.

```
githits docs read <docs-read-target>
githits docs read <historical-page-id> --lines 10-80
githits docs read <docs-read-target> --verbose
githits docs read <docs-read-target> --json
```

Reads a documentation page returned by `docs list` or search results. Use a sufficient search snippet directly; otherwise use the search header target and location or replay the exact `followUp` from JSON when its backend-selected selector or bounds matter. A `[docs page]` header is a page locator. From `docs list`, pass `docsReadTarget`. Hosted/crawled HTTP(S) targets address mutable current content. Search JSON preserves the backend descriptor, with a separate selector when selected and bounds independent of preview/evidence coordinates. Snapshot-pinned repository documentation keeps its backend-selected target and ranges in JSON. Historical crawled IDs remain compatible. URL reads resolve only active existing content and never enqueue crawling. Default output is content-only for easy piping; `--verbose` adds a metadata header.

**Fragments and line ranges.** An HTTP(S) fragment needs no explicit range and resolves the heading plus its full subtree through the next equal-or-higher heading. `--lines 10` selects exactly line 10; `--lines 10-40`, `--lines 10-`, and `--lines -40` retain their range semantics. Either caller-supplied bound intentionally replaces fragment resolution with a page-relative range. Written bounds must be positive integers at most 2,147,483,647, the GraphQL Int ceiling; invalid bounds fail locally. The backend defaults omitted bounds, clamps an end beyond EOF, and rejects invalid starts/ranges. The CLI never strips or normalizes opaque IDs and does not infer publisher anchor slugs.

**Output envelope.** `{docsReadTarget, pageId, title?, sourceKind?, sourceUrl?, repoUrl?, gitRef?, filePath?, totalLines, startLine?, endLine?, anchor?, content}`. `pageId` remains a compatible locator and `sourceUrl` remains provenance. Hosted/crawled locators resolve mutable current content rather than a snapshot; repository targets remain snapshot-addressed. The range is the actual returned absolute page range, `totalLines` is the whole stored page extent including a trailing empty line, and an empty page has no bounds. `anchor` identifies a successfully resolved indexed section. Verbose text prints each distinct locator once plus range/anchor metadata. Repo-backed docs include exact source metadata for `code read` follow-up.

`DOCUMENTATION_SECTION_UNRESOLVED` is a non-retryable section error with reason `not_found`, `ambiguous`, `inexact_range`, or `unsupported_format`; page absence remains non-retryable `NOT_FOUND`. This deprecated alias remains on the legacy `getDocPage` root. Compact `githits read <docs-target>` uses `ReadService` and the backend `Query.read` union, which requires both `CodeContextResult` and `GetDocPageResult` branches plus the selected minimum fields, including `contentRange`. Roll out that backend schema first; compact reads have no old-schema fallback.

**Troubleshooting.** Same debug areas as the `pkg` family.

### `githits code diff`

With interactive stdin and stdout, the CLI offers browser sign-in when no
session is available, then runs the comparison.

```sh
githits code diff npm:express 4.18.1..4.18.2
githits code diff npm:express 4.18.1..4.18.2 --stat
githits code diff npm:express 4.18.1..4.18.2 --name-status -- 'lib/**/*.js'
githits code diff --repo-url https://github.com/expressjs/express v4.18.1..v4.18.2 --name-only
```

Compares repository trees resolved from package versions or repository refs,
left-to-right. Package targets must omit a version and repository targets must
omit a ref because both endpoints belong in the required two-dot range.
Package addressing resolves package, repository, version, and exact-commit
identity, but every raw diff is repository-wide. It does not discover or filter
to a package directory. Sibling package paths may therefore appear, and a
bounded relevance-ranked result may contain no files from the addressed
package. That absence does not prove the package is unchanged.

Three-dot merge-base syntax and `--git-ref` are rejected. The optional value
after `--` is one caller-supplied repository-relative bounded glob, not a full
Git pathspec or verified package scope. It narrows repository paths without
changing the effective scope. A backslash escapes one following non-slash
character according to the backend grammar.

Patch output is the default. `--stat`, `--name-only`, and `--name-status`
select cheaper views and are mutually exclusive with `--patch` and each other.
`--max-files` applies to every view after deterministic repository-relative
relevance ranking; `--max-patch-bytes` is patch-only. The CLI does not send
client defaults for either bound.

The selected Git-like view stays on stdout. Exceptional completeness,
truncation, legacy-`UNKNOWN` scope, content-safety, and display-only path
warnings stay on stderr; normal repository scope is not a warning.
`--verbose` adds exact resolutions and `scope: repository` there. JSON keeps
package target identity, exact resolutions, effective repository scope, caller
filters, completeness, and truncation as separate facts in the lean
selected-view envelope, including authoritative paths in normalized patch
headers. Text paths use reversible Git-style quoting rather than deleting
control characters. Stat columns use terminal-cell width, so wide Unicode and
emoji filenames remain aligned. Interactive color-capable terminals use
red/green patch lines, stat bars, and summary direction markers, cyan hunk
headers, and colored change status letters; redirected output and `NO_COLOR`
remain plain. Empty
authoritative diffs exit 0. Caller-selected
`--max-files` and `--max-patch-bytes` bounds may intentionally produce partial
patches and still exit 0 with warnings. Unexpectedly incomplete or non-applicable
plain patches are suppressed and exit 1; name, stat, and JSON views preserve
their structured partial evidence. Suppression diagnostics name binary and
metadata-only causes and direct terminal users to stat/name views. Patch output
is applicable unified-diff content but may omit Git metadata such as index and
mode headers. Request, auth, resolution, and backend errors also exit 1.

This command and the public MCP `code_diff` tool are stable and available
without experimental configuration. MCP defaults to name-status inventory;
CLI defaults to patches. The public guide documents their repository-wide
scope. Hosted MCP availability follows adoption and deployment of the released
MCP package; see [source diff](code-diff.md).

### `githits code files`

The next three commands are TypeScript-only. Native keeps `code diff` and
uses [list](unified-list.md), [read](unified-read.md) and
[grep](unified-grep.md) for navigation.

```
githits code files npm:express
githits code files npm:express lib                      # scope by prefix
githits code files npm:express lib --verbose            # + language / type / size
githits code files --repo-url https://github.com/expressjs/express --git-ref main lib
githits code files npm:express --json
```

Lists files in an indexed dependency. `[spec] [path-prefix]` positionals mirror `code read` / `code grep` so the three commands chain without friction. `[path-prefix]` is a literal directory prefix; glob / extension filtering is not supported by the backend today (tracked as an upstream ask).

**Plain output (default).** One bare path per line on stdout — pipe-friendly. No header, no annotations. `code files npm:express lib | xargs -I{} …` works cleanly.

**`--verbose`.** Adds a contextual header (`<identity> · <count>`), the resolution line (`indexed at <ref> · commit <sha>`), and per-row language / file-type / byte-size annotations.

**`stdout` vs `stderr` routing (plain mode).** Truncation warnings (`More files available — pass --limit higher …`) and empty-result hints go to **stderr**, not stdout, so they stay visible to humans without polluting pipes. In `--verbose` the same text renders inline.

**Addressing ambiguity guard.** In `--repo-url` mode, a positional that matches a known registry prefix (`npm:`, `pypi:`, `hex:`, `crates:`, `nuget:`, `maven:`, `zig:`, `vcpkg:`, `packagist:`, `rubygems:`, `go:`, `swift:`, `pub:`) is rejected with a "looks like a package spec" error — catches `code files npm:express --repo-url …` typos that would otherwise silently interpret the spec as a path prefix. The guard uses the shared registry spelling parser, so it also rejects `cargo:`
(including malformed package-looking inputs such as `cargo:` or `cargo:serde@`)
and case/whitespace variants. Canonical registry lists remain unchanged.

**Exit codes.** `0` on success (including empty results — absence of files is not an error). `1` on error (authentication, indexing, invalid arguments, backend failures).

### `githits code read` (deprecated alias)

Prefer `githits read <target> <path>`; this alias retains its output and options.

```
githits code read npm:express lib/express.js
githits code read npm:express lib/express.js --lines 1-40
githits code read npm:express lib/express.js --verbose  # + header + gutter
githits code read --repo-url https://github.com/expressjs/express --git-ref main lib/express.js
githits code read npm:express lib/express.js --json
```

Reads a file from an indexed dependency through the legacy `fetchCodeContext`
root. `<path>` is package-relative in spec mode, repo-relative in `--repo-url`
mode. Compact `githits read <target> <path>` uses `ReadService` and
`Query.read`; this deprecated alias remains available so its usage is visible
as a compatibility cohort.

**Plain output (default).** Raw file bytes, verbatim (preserves the backend's trailing newline). Piping `code read … | grep …` or `code read … > file` round-trips cleanly.

**`--verbose`.** Adds the `<path> · <language> · lines <N-M> of <total>` header and a right-aligned line-number gutter. No stderr routing — `read` has no truncation path.

**Line ranges.** `--lines 10` selects exactly line 10. Use `--lines 10-40` for a closed range, `--lines 10-` for an open end, `--lines -40` for an open start, or append the range directly to the path as `lib/express.js:10-40`. `--start <n>` / `--end <n>` are the verbose equivalents. All written bounds, including explicit flags and numeric path suffixes, must be positive integers at most 2,147,483,647. Combining forms is rejected. Unified top-level `search` prints file-backed hits in the same `path:range` form so users can copy directly into `code read`.

**Binary files.** Plain mode writes `Binary file — cannot display as text.` to stdout (consistent with `grep`'s binary-file convention). `--verbose` adds the header above the sentinel. `--json` exposes the classification via `isBinary: true` with `content` omitted — agents branch on the flag, not a null check.

**Exit codes.** `0` on success. `1` on error. Exact paths are classified as missing (`FILE_NOT_FOUND`), excluded from the index (`FILE_PATH_EXCLUDED`), or unverifiable by the source inventory (`SOURCE_FILE_INVENTORY_UNKNOWN`); terminal output directs users to `code files` to inspect indexed paths. With `--json`, those codes and legacy `NOT_FOUND` messages that specifically describe a missing file path add a structured `details.action`. It names `githits code files`, the applicable positional path-prefix narrowing (or its omission at repository root), and `githits read` so callers can retry without translating MCP tool names. Client-side `INVALID_ARGUMENT` errors likewise name the CLI positional and option syntax; for example, a directory-shaped read path points to `githits code files` and `githits read` rather than MCP tools.

### `githits code grep`

```
githits code grep npm:express middleware
githits code grep npm:express middleware src/ -C 2
githits code grep npm:express "router\\.(use|get)" --regex --glob 'lib/**/*.js'
githits code grep --repo-url https://github.com/expressjs/express --git-ref main export lib/
githits code grep npm:express middleware --path lib/express.js --json
```

Deterministic text grep over indexed dependency or repository source. Defaults to
Unicode-aware case-insensitive literal matching across the whole target. Pass
`[path-prefix]`, `--path`, `--glob`, or `--ext` to narrow scope. `--regex` switches
to RE2 regex mode: `foo|bar` matches alternatives; `foo\|bar` matches literal
`foo|bar`. Single-quote shell patterns (`'foo|bar'`, `'foo\|bar'`). Literal mode
preserves backslashes. Content-index regexes need usable literal text; a single
exact-file execution route permits anchorless regexes. A selector alone does not
guarantee that route. Max pattern 200 UTF-8 bytes. For discovery and ranking,
use top-level `githits search` instead.

Repeat `--symbol-field` to hydrate enclosing symbol metadata; supported values
are `symbol_ref`, `name`, `qualified_path`, `kind`, `category`, `arity`,
`is_public`, `file_path`, `start_line`, `end_line`, `content_hash`, and
`parent_path`. Hints appear under each `--verbose` match, with the full payload
in `--json`.

**Plain output (default).** One `file:line:text` record per match on stdout, pipe-friendly and deterministic. `-C/--context`, `-A/--after-context`, and `-B/--before-context` add surrounding lines. Distinct match groups are separated by `--`.

**`--verbose`.** Adds a summary header and grouped file sections with a `>` marker on match lines.

**`stdout` vs `stderr` routing (plain mode).** Pagination and zero-match decision guidance go to **stderr** so stdout stays machine-friendly. Empty guidance reports scanned/in-scope counts and the served ref/version when known. A completed scan with zero files in scope recommends loosening selectors; otherwise it recommends changing the pattern or using conceptual `search`, and explicitly rejects an unchanged repeat. When the failed call enabled `--case-sensitive`, it also recommends dropping that flag. An incomplete empty page instead preserves truncation or `--cursor` continuation guidance.

**Exit codes (grep-compatible).**

- `0` — at least one match.
- `1` — zero matches. Fires in both plain and `--json` modes so scripting (`if code grep X file; then …`) behaves consistently across surfaces.
- `2` — error (missing file, indexing, invalid arguments, backend failure). Distinguished from "no match" so scripts can branch correctly.

This is still the standard `grep(1)` contract even though the output includes file paths by default.

For exact `--path` errors, terminal output distinguishes missing, excluded, and source-inventory-unverifiable paths and directs users to `code files`. With `--json`, `details.action` names `githits code files`, the applicable positional path-prefix narrowing (or its omission at repository root), and `githits code grep --path`.
Client-side `INVALID_ARGUMENT` errors use CLI positionals/options and name `githits code files` when file listing is the recovery.

**Pattern note.** `GREP_REPO_PATTERN_NOTE` supplies the legacy `githits code grep` help text. MCP `grep` has its own schema and defaults to regex; see [Unified grep](unified-grep.md).

## Architecture

```
CLI command (src/commands/search.ts)
  └─ searchAction(query, options, deps)
       ├─ requireAuth(deps)
       └─ deps.codeNavigationService.search(params)
            └─ CodeNavigationServiceImpl makes package/source API call

CLI command (src/commands/read.ts, compact target)
  └─ readAction(target, path?, options, deps)
       ├─ validate and apply the existing source-specific range policy
       └─ deps.readService.read(params)
            └─ ReadServiceImpl makes one package/source Query.read call

CLI command (src/commands/grep.ts)
  └─ grepAction(pattern, targets, options, deps)
       └─ deps.grepService.grep(params)
            └─ GrepServiceImpl makes one mixed-source Query.grep page

```

TypeScript compatibility commands keep their legacy service roots: `githits code read`
uses `fetchCodeContext`, `githits docs read` uses `getDocPage`, and
`githits read --repo-url ...` uses `fetchCodeContext`. The structured repository
URL plus git-ref form is retained there because a ref containing `#` cannot be
encoded losslessly in the compact target syntax.

Each command follows this pattern:

1. **Focused dependency interface** — Only the deps the action needs (e.g., `SearchDependencies`), not the full `Dependencies` container
2. **Testable action function** — Pure logic that accepts deps via parameter injection
3. **Registration function** — `registerXxxCommand(program)` handles Commander setup with lazy `createContainer()` inside the action callback

### Shared Code with MCP Tools

| Shared Module | Used By |
|---|---|
| `GitHitsService` (via container) | `example` and always-on MCP tools |
| `CodeNavigationService` (via container) | top-level unified `search` / `search-status`, MCP indexed-search tools (`search`, `search_status`), and the legacy `githits code` command group |
| `ListService` (via container) | top-level CLI and MCP `list` against package, repository, or explicit site inventories |
| `ReadService` (via container) | compact top-level `read` and advertised MCP `read`, backed by one `Query.read` request |
| `GrepService` (via container) | top-level CLI and advertised MCP `grep`, each using one mixed-source `Query.grep` page |
| `requireAuth()` from `packages/mcp/src/shared/require-auth.ts` | all CLI commands and auth-required MCP tool handlers |

## Adding a New CLI Command

1. **Create command file** — `src/commands/new-command.ts` with `XxxDependencies` interface, `xxxAction()`, and `registerXxxCommand()`
2. **Create test file** — `src/commands/new-command.test.ts` testing action directly via deps injection
3. **Export from barrel** — Add to `src/commands/index.ts`
4. **Register in CLI** — Import and call `registerXxxCommand(program)` in `src/cli.ts`
5. **Update help text** — If the command is a primary workflow, add it to the `addHelpText("after", ...)` block

For complex commands with multiple submodules, a subdirectory (`src/commands/xxx/`) with an `index.ts` barrel is acceptable (see `init` command for example).

## Error Handling

- **Auth errors** — `requireAuth()` throws; command or root boundaries render the failure and exit 1. JSON callers receive `AUTH_REQUIRED` with the existing local/server source details.
- **Service errors** — Caught in action, printed to stderr via `console.error("Failed to <operation>: <message>")`, then `process.exit(1)`. REST transport errors distinguish connection failures from timeouts. REST and GraphQL HTTP classifiers retain the status and bounded JSON details; non-JSON HTML/plain-text response bodies are not printed.
- **Validation errors** — Checked before service call (e.g., mutually exclusive target selectors), printed to stderr, `process.exit(1)`
- **Unexpected errors** — All asynchronous startup, registration, pre-action, and action failures terminate through the root CLI boundary. The default output is a normalized single-line message plus doctor/issue guidance, never a Node stack trace.
- **Debug stacks** — Set `GITHITS_DEBUG=cli` or `GITHITS_DEBUG=*` to include the original stack for terminal diagnostics. The root JSON error envelope never appends a stack.
- **JSON errors** — Under `--json`, command failures and root startup/registration/action failures emit `{error, code, retryable, details?}` on stderr. Both CLI hosts report parser failures (missing arguments or option values, unknown options or commands, and excess arguments) as `INVALID_ARGUMENT`. Before parsing succeeds, the presence of a standalone `--json` token selects the error envelope even when the command is unknown. After parsing succeeds, the parsed options determine the output mode. Existing configuration argument errors keep that code; root auth failures reuse `AUTH_REQUIRED`, while unclassified root failures, including storage failures, use `UNKNOWN`. These root failures exit 1 and set `retryable: false`; command-specific mapped codes and retryability remain unchanged. Do not infer retry safety from `UNKNOWN`.

When several arguments are invalid, each host may report a different error first while keeping the same JSON envelope, `INVALID_ARGUMENT` code and exit status 1. For `login --bogus --port 0 --json`, native reports the unknown option and TypeScript reports the invalid port, and for `login -- --json`, native reports an unsupported option and TypeScript reports an extra operand.

The root CLI configures Commander's JSON error interception before constructing
child commands, including the lazily registered command groups. Commander does
not write parser diagnostics or error-help pages directly in that mode. The
root boundary writes one JSON object with a trailing newline; failures before
command output keep stdout empty. Successful help/version retain their normal
output and exit 0, classified by exit status rather than the Commander code
string. Routine advisory update notices are skipped for JSON invocations;
required-update enforcement retains its own `UPDATE_REQUIRED` envelope.
Explicit debug/telemetry streams and command-specific progress output are
separate opt-in/existing behaviors, not part of this root error envelope.

## Output Modes

All commands support two output modes:

- **Default** — Human-readable terminal output (markdown for `example`, formatted result blocks for unified `search`)
- **`--json`** — Machine-readable JSON for piping to `jq`, other tools, or agent consumption

## Global Flags

- **`--no-color`** — Disables colored output by setting `NO_COLOR=1` env var via a root-level `preAction` hook. All downstream `shouldUseColors()` calls pick it up automatically.

## Runtime Diagnostics

- **`GITHITS_TELEMETRY=1`** — Emits an end-of-run timing summary to stderr without polluting normal stdout. Current spans cover command registration, container creation, token loading/refresh, and the outbound API/package-intelligence request.

## Product Smoke

`bun run smoke:cli` is the local live-capable suite. It launches source through
`bun run dev`, verifies the isolated stable cohort (including `research` help,
validation and auth probes) and that a legacy `[experimental] tools = true`
config leaves the command set unchanged, and runs the stable live corpus plus
CLI/MCP JSON parity when local credentials are available; live probes are
skipped with an explicit `AUTH_REQUIRED` message without credentials.

`bun run smoke:cli:built` is the secret-free CI product check. After
`bun run build`, its Bun harness launches `node <absolute dist/cli.js>` and:

- parses the root `Commands:` table and requires the exact stable top-level
  product command set, including `research`, with and without a legacy opt-in;
- verifies JSON and terminal authentication failures under isolated file auth;
- strips inherited credentials and redirects all config roots and GitHits URLs;
- exits before live probes or parity calls.

The shared launch target remains an argument vector at every subprocess layer,
including paths containing spaces. `--cli-entry <path>` selects a built target;
omitting it preserves source-mode behavior. CI runs the built CLI and MCP smoke
commands in one step with a two-minute combined timeout.

## Key Reference Files

| File | Purpose |
|---|---|
| `src/commands/example.ts` | Example-search command implementation |
| `src/commands/search.ts` | Unified search and search-status command implementation |
| `packages/mcp/src/shared/require-auth.ts` | Auth guard shared with MCP server |
| `packages/mcp/src/shared/colors.ts` | ANSI color utilities and `shouldUseColors()` |
| `src/container.ts` | Dependency container with `githitsService`, source services, and `readService` |
| `src/commands/init/init.ts` | Init command orchestrator |
| `src/commands/init/agent-definitions.ts` | Agent detection and setup config |
| `src/commands/init/setup-handlers.ts` | CLI exec and config file merge logic |
| `src/services/prompt-service.ts` | Interactive prompt abstraction |
| `src/services/exec-service.ts` | CLI command execution abstraction |
| `scripts/smoke-launch-target.ts` | Source/built CLI argument-vector selection shared by smoke harnesses |
| `scripts/cli-smoke.ts` | Local live and secret-free built CLI product smoke |

## Related Documentation

- [`tools.md`](./tools.md) — MCP tools that share business logic with these commands
- [`mcp-cli-parity.md`](./mcp-cli-parity.md) — rules for dual-surface tools (CLI ↔ MCP)
- `docs/guidelines/ARCHITECTURAL_GUIDELINES.md` — DI and testing patterns

Direct repository targets accept full HTTPS URLs for public repositories. The backend decides which hosts are supported. The shared parser validates URL syntax and retains path checks and shorthands for known providers. Repository refs use an `@` suffix and may contain `/` and `@`. Package targets retain registry-native coordinates, including `zig:cb/owner/repo` and `swift:gitlab.com/group/project`.

See [Repository target grammar](repository-targets.md) for the shared syntax and provider-preserving response identity.
