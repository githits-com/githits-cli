# GitHits Init Setup

## Purpose

`githits init` connects coding agents through MCP or installs direct CLI
skills. MCP setup recommends supporting skills and instructions in a separate
selector. This document records the shipped
selection model, skill placement, migration behavior, and human-readable
output contract. See [native setup and removal](native-init.md) for the
Rust execution paths and comparison matrix.

## Host definitions

`crates/githits/data/init-hosts.json` owns the ordered agent list, detection
rules, path templates, setup methods and MCP entry shapes. TypeScript imports
it directly and the native CLI embeds it. Each host implementation resolves
paths and runs availability probes at runtime. Project paths are relative to
the selected project. The first component of a user or detection path names
a platform or agent root. A directory link keeps a legacy file descriptor
for inspection and uninstall. Skill locations remain in
`crates/githits/data/installed-mcp-skill.json`.

Google Antigravity is one target (`google-antigravity`) for the app and CLI.
Setup checks for `agy` on PATH, then falls back to `~/.gemini/antigravity`
or [`~/.gemini/antigravity-cli`](https://antigravity.google/docs/cli/reference/).
The shared `~/.gemini` directory alone does not identify Antigravity.

### Host discovery and configuration files

- The native [GitHub Copilot](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)
  target (`github-copilot-cli`) detects `copilot` or its user configuration files.
  It uses `$COPILOT_HOME/mcp-config.json` (default `~/.copilot/mcp-config.json`)
  and the `mcpServers` map. [Copilot project settings](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers)
  can coexist. Copilot CLI 1.0.129 selects a single file per folder.
  With `.mcp.json` present, `copilot mcp list` ignores all servers in
  `.github/mcp.json`, even when `.mcp.json` is empty. Copilot-only setup
  uses the first existing file in that order and defaults to `.mcp.json`
  when neither exists. Claude Code and Pi's adapter use only `.mcp.json`.
  When a combined install creates a checkout entry, setup checks Copilot
  against that entry and leaves the shared file unchanged.
  Preserve mode keeps a hosted GitHits entry from the committed file when
  creating `.mcp.json`, even on a machine without Copilot. Explicit
  `--local` still selects stdio.
  The editor-managed `vscode` and `vscode-insiders` targets use
  separate user profiles and share `.vscode/mcp.json`, project `AGENTS.md`
  and [personal instructions](https://github.com/microsoft/vscode/blob/25119fd2/src/vs/workbench/contrib/chat/common/promptSyntax/config/promptFileLocations.ts#L187)
  in `~/.copilot/instructions`. Copilot CLI and Devin receive skills without
  additional instruction blocks. Existing editor
  settings stay in place. Check for forwarded definitions when switching.
- VS Code detection checks the editor directory first. If absent, the
  `code` or `code-insiders` launcher must report the expected desktop edition
  and list `--user-data-dir` in its help. [Remote launchers](https://github.com/microsoft/vscode/blob/25119fd2/src/vs/server/node/server.cli.ts#L40-L84)
  omit that option but can print identical version information.
  On Linux with `WSL_DISTRO_NAME` or `WSL_INTEROP` set, check existing
  profiles only. Calling the Windows launcher even with `--help` can
  install VS Code Server inside WSL.
  Follow the [editor's user data resolver](https://github.com/microsoft/vscode/blob/25119fd2/src/vs/platform/environment/node/userDataPath.ts#L27-L106)
  for `VSCODE_PORTABLE/user-data`, `VSCODE_APPDATA` and Linux
  `XDG_CONFIG_HOME` before platform defaults. The portable directory does
  not identify the edition, so portable setup requires a verified launcher.
  Both editions share one portable removal choice, even without the launcher.
  Run help probes outside the checkout to avoid resolving local launchers.
  Skip discovery if the specified portable directory is missing. In mixed
  installations, [installer builds can ignore the portable variable](https://github.com/microsoft/vscode/blob/25119fd2/src/bootstrap-node.ts#L238-L247).
  Setup cannot infer that distinction from launcher help. Run setup with
  `VSCODE_PORTABLE` unset for an installed edition. Per-launch
  `--user-data-dir` overrides and named profiles are outside this lookup.
- [Devin](https://docs.devin.ai/cli/extensibility/mcp/configuration)
  uses `devin` or its user directory, `~/.config/devin` or `%APPDATA%/devin`.
  Target the dedicated `mcp_config.json` layout from v3000.3 onwards.
  Project setup reuses the file defining GitHits. The personal override
  `.devin/mcp_config.local.json` takes precedence over `.devin/mcp_config.json`.
  For a new entry, use the personal file if present and the shared project
  file otherwise. Legacy Windsurf files stay separate.
- OpenCode checks JSON and JSONC in the project root and `.opencode`.
  [OpenCode's user directory](https://github.com/anomalyco/opencode/blob/fafe77b5/packages/cli-rs/crates/local/src/paths.rs#L35-L45)
  is `OPENCODE_CONFIG_DIR`, `$XDG_CONFIG_HOME/opencode` or `~/.config/opencode`,
  in that order. OpenCode reads its global `AGENTS.md` there too.
  [Kilo's runtime](https://github.com/Kilo-Org/kilocode/blob/fffab441/packages/core/src/global.ts#L77-L82)
  selects `KILO_CONFIG_DIR`, `$XDG_CONFIG_HOME/kilo` or `~/.config/kilo`.
  Kilo checks both forms at the project root and in `.kilo`.
  A file containing unrelated servers does not block setup. If several
  OpenCode or Kilo files define GitHits, consolidate the entries before
  retrying. Disabled entries and broken links remain authoritative.
- Uninstall checks each supported file in the selected scope, including lower
  layers. It removes GitHits once per shared entry and keeps other servers.
  An unreadable file is reported as a failure. Removal still proceeds in
  readable files, and interactive cleanup retains the affected tool's guidance.
  Windows user removal also checks the previous Zed settings under
  `~/.config/zed` and OpenCode settings under `%APPDATA%/opencode` (unless
  `OPENCODE_CONFIG_DIR` selects a separate profile). Setup never writes a
  new entry to these legacy locations. Guidance follows the active home.
- On Windows, Zed settings and instructions use `%APPDATA%/Zed`. Linux
  respects `XDG_CONFIG_HOME`.
- Cline CLI follows [the SDK's settings resolver](https://github.com/cline/cline/blob/9989d143/sdk/packages/shared/src/storage/paths.ts#L447-L453).
  `CLINE_MCP_SETTINGS_PATH` selects the exact file. Otherwise use
  `settings/cline_mcp_settings.json` in [the active data directory](https://github.com/cline/cline/blob/9989d143/sdk/packages/shared/src/storage/paths.ts#L186-L192),
  in order of precedence `CLINE_DATA_DIR`, `CLINE_DIR/data`, `~/.cline/data`.
  Ignore whitespace-only overrides. Hosted sign-in uses [the CLI OAuth menu](https://github.com/cline/cline/blob/9989d143/apps/cli/src/commands/plugin.ts#L127-L135).
  The [VS Code extension rollout](https://github.com/cline/cline/blob/9989d143/apps/vscode-rollout/README.md)
  can use a different backend. Its [old profile files](https://github.com/cline/cline/blob/9989d143/apps/vscode/src/hosts/vscode/mcp-settings-legacy-migration.ts#L237-L265)
  can be migration inputs. Do not infer the active extension settings from their presence.
  Kiro accepts `kiro-cli` and Hermes Agent verifies the version banner for
  the ambiguous `hermes` executable. Codex and Pi direct user file cleanup
  works even after their executable disappears.
- Prefer [Antigravity](https://geminicli.com/) and [Kiro](https://github.com/aws/amazon-q-developer-cli#readme)
  for new installs. Retain the old Gemini and Q identifiers and removal paths.

With workspace dependencies installed, run
`cargo test --locked --release -p githits --bin githits compare_init_hosts -- --ignored`
to compare the TypeScript factories and native host definitions in isolated
homes with stub commands.

## Setup and selection

Interactive setup and staged `--install-agents` setup use the same per-agent
status model. A selected agent can need MCP setup, guidance repair, or both;
an already-configured but unselected agent is reporting-only and is never
retargeted. Guidance-only and stale-skill cleanup selections do not mutate MCP
configuration or start local CLI authentication. Interactive setup may separately
offer hosted sign-in for selected usable connections, with consent for each
command. An empty selection prints `Nothing selected, no
changes made` and returns before review, authentication, or writes.

The first prompt asks `How would you like to set up GitHits?` and offers:

1. Connect via remote MCP (recommended), preselected.
2. Run MCP locally (supports experimental features): local where supported,
   remote otherwise. Experimental tools remain opt-in on local integrations.
3. Use the CLI with supporting skills.
4. Exit.

Both MCP routes choose scope and agents before the selector
`Install supporting skills and instructions?`:

- `Install skills and instructions (recommended)`, selected by default, explains
  when/how guidance helps and that it adds files for the selected agents.
- `Configure MCP only` configures the connection without adding guidance files.

Project descriptions say files enter this repository and may be committed.
Declining recomputes the selection and exits before auth/writes when only
repair remains. Interrupting the selector writes nothing. Explicit guidance
flags and `--yes` bypass this step, as do empty, verified no-op, manual-only
and unsupported-guidance selections. Agent rows do not promise guidance before
consent. `--no-guidance` retains the interactive remote default.

### Direct CLI setup

The CLI route chooses scope and agents using the catalog's availability stage,
without resolving/probing MCP configuration. It offers only verified skill roots;
project skill support is independent of MCP project support. It reviews exact,
deduplicated paths, authenticates with existing CLI login/recovery, then writes
and verifies `githits-code` and `githits-package` plus their reference files.
It also writes the CLI-only managed block (`cliBlock`) into the instruction
file of each selected agent that has one at that scope, when that file has no
GitHits block yet. An existing
block that is not a CLI block, including the MCP block or a block the user
edited, is kept unchanged. Existing MCP settings and other skills are retained.
No MCP/onboarding skill is added. The skills use a CLI binary or `npx`; init
does not install a global binary.

Skills are integral to this route, so there is no second guidance selector.
Combining it with `--no-guidance` fails immediately, before scope selection or
agent detection. Empty selection needs no auth or writes. No detected supported
host prints manual `npx skills add githits-com/githits-cli` instructions to choose
the two CLI skills and then sign in.

An unchanged skills install skips review/writes but still checks CLI auth.
Authentication cancellation precedes writes; skipping or continuing without
sign-in installs skills and prints login next steps without claiming readiness.
Missing auth dependencies warn. Write/verification failures return nonzero.
The success row requires verified skill files and CLI sign-in. It makes no
claim about service readiness. Setup discloses shared-root visibility, and a
new agent session loads the installed skills.

`--remote` and `--local` are mutually exclusive profile selectors and bypass
that profile prompt. `--remote --no-guidance` configures hosted MCP without
writing guidance. An interactive profile choice requests migration. Fresh
no-selector staged/`--yes` setup remains local-first; reruns preserve a valid
canonical local or hosted transport. On file routes a single matching
server name with different capitalization and an exact hosted value
also keeps hosted transport. Setup repairs the name before reporting
the connection as configured. Extra fields, including Amazon Q defaults,
do not qualify for this exception. When a single valid, enabled alias
needs local setup, Codex and Amazon Q use their existing user file
editors to replace it. The exact-name add commands would create a second
entry. The update row names the old key and the JSON change includes
`replacedKey`. Repeated JSON or JSONC members count
separately. Setup leaves repeated identical names alone in every mode.
Distinct case variants require an explicit migration or manual cleanup.
The file writer repeats the duplicate check on the source it edits so a
change during confirmation cannot silently merge entries. A host blocked by a server name or file location conflict
gets no guidance writes. The completion summary groups
hosts by the actual server name for the selected scope.
For an exact hosted Hermes
entry, rename only the YAML key so sibling aliases retain their anchors.
Preserve mode does not infer installation
history. Grok Build (Cursor) has the same hosted config in both profiles, so no-selector
setup retains its existing four-skill policy; explicit remote requests the
MCP-only subset. There is no fallback to another transport after a failure.

Claude Code and Gemini CLI user setup use host commands to repair a
single differently capitalized key whose complete value is the hosted
HTTP entry. Gemini also accepts the older `httpUrl` form. After legacy
cleanup, setup rechecks the original key and value, removes that exact
name and confirms absence before adding `githits`. It verifies one
canonical entry with the selected transport. An explicit local migration
uses the same sequence. If replacement fails and the entry is gone,
setup prints a command to restore the previous hosted name and a scoped
retry. This retry pins the chosen transport because an empty file no
longer tells setup to preserve hosted access. If the original entry
changed or remains installed, the retry keeps the original flags.
User setup for these two hosts blocks competing names in every mode
before cleanup. Their exact-name commands cannot collapse case variants
during a migration. A single differently capitalized entry without an
exact hosted value also blocks setup. The user can rename or remove it.
This protects local, custom, disabled and malformed entries from a
second server. These checks do not apply to uninstall.
After confirmed removal, the retry pins the chosen
transport even if the new entry cannot be verified. Gemini has no
conditional remove or add. An edit saved between the final check and
Gemini reading the file can be lost. Setup does not lock host settings
during review or browser sign-in. An entry added under the canonical
name during that wait can be replaced by the selected setup, including
Claude Code's remove and add commands.

Staged `installableIds` remains
MCP-only; `actionableIds` adds guidance repair. The top-level `setupProfile` is
`remote`, `local`, or `preserve`; per-agent `setupProfile` and `transport` report
the resolved policy/connection. Follow-up commands retain the exact explicit
selector, scope, IDs, `--no-guidance`, and JSON mode.

Claude Desktop always reports `manual_action_required` and the exact directory
page https://claude.ai/directory/githits. The user chooses Connect/Install and
signs in in Claude, then verifies tools in a new conversation. Init never
activates the connector, opens its browser flow, writes Desktop MCP/skills, or
claims it is connected. `manualActionIds` and per-entry `manualAction` describe
this separately from automatic installation. Desktop-only setup returns without
write confirmation or CLI auth; mixed setup keeps manual outcomes outside the
automatic success/failure counts. Unselected Desktop receives no handoff.
Legacy Desktop local bytes are retained and reported when detected; explicit
uninstall can remove that local config. Connector disconnection belongs to
Claude. Desktop remains unsupported at project scope.

## MCP transport and authentication

Host definitions own native config formats, verified locations/scopes, effective
transport, guidance profile, and remote auth instructions. Init resolves these
before scanning and retains them through checks, writes, verification, and
reporting. Setup reuses the existing command/config-file/composite executors.
Config-file checks and native command file probes share one pure classifier;
malformed/unreadable and disabled entries block setup before MCP mutation.
Canonical remote matching preserves host-owned extras, including Q serialized
defaults and Cline settings, while rejecting conflicting local commands/URLs.

Hosted MCP uses https://mcp.githits.com and host-owned OAuth. Entirely hosted
setup and guidance-only repairs do not construct CLI login dependencies. Local
CLI auth only applies to selected local integrations. Configuration success is
not an authenticated tool-discovery result; remote next steps also appear on
configured/guidance-only paths. Interactive setup checks supported native host
status and offers sequential sign-in commands with individual confirmation;
unresolved hosts retain their own authentication instructions. The `cursor` ID targets
[Grok Build desktop](https://docs.grok.com/build/agents-window/mcp), formerly
Cursor. Keep the existing user and project `.cursor/mcp.json` files and
the `GitHits` key. Desktop sign-in uses Customize > MCPs. The
[TUI](https://docs.grok.com/build/features/mcp-servers) can import those files
and uses `/mcps` for sign-in. Native TOML takes precedence. The setup command
leaves it untouched and `grok inspect` reports the active source.
The legacy Cursor CLI uses `agent mcp login GitHits`. Verification and new-session
discovery are documented in `TROUBLESHOOTING.md`.
Staged Cursor-only auth keeps `managed_by_cursor`; other hosted-only setup uses
`managed_by_host`, with additive per-host `remoteAuth` instructions for mixed runs.

Interactive sign-in steps follow the selected tools; see [setup reporting](./init-setup-output.md#partial-failures) for selection and no-op behavior.

Claude Code user setup reuses an enabled plugin serving hosted GitHits MCP
and otherwise adds its native HTTP or stdio entry without removing plugins.
Gemini retains legacy extension cleanup before native HTTP or stdio add. Gemini file checks accept both current `{type:"http",url}`
and legacy `httpUrl` user HTTP representations independently of connection
health. User file probes honor `GEMINI_CLI_HOME` as the base containing
`.gemini/settings.json`, matching Gemini native add; project settings remain
relative to the project. Q remote writes the existing `~/.aws/amazonq/mcp.json` map; local add
uses `--force` for explicit replacement and uninstall uses `--name githits`.
Codex remote user/project setup edits native TOML directly: `codex mcp add
--url` starts browser OAuth and would block unattended setup. Login remains the
separate `codex mcp login githits` step. User checks/writes honor `CODEX_HOME`
(default `~/.codex`); relative overrides are resolved before isolated probes.
After installing or verifying Codex guidance, setup reports when a sibling
`AGENTS.override.md` takes precedence over the managed `AGENTS.md`. Codex
skips blank user overrides but selects project files by name before reading
their contents. The notice appears in terminal output and staged JSON
`instructions`. Setup keeps the regular file as its target for other agents
and leaves the override under user control. This check is independent of
plugin reuse, MCP configuration and sign-in.
Local Codex accepts enabled custom/pinned stdio commands and detects the CLI
with bounded PATH/version probes.

The [ChatGPT GitHits plugin](https://chatgpt.com/plugins/plugin_asdk_app_6ae059be511481918e3573fb5885dbb8)
is an account-level option. User-level remote and preserve modes check for
an existing direct entry first. Explicit `--remote` reads the TOML file and
surfaces file errors, including broken links. Preserve mode uses
`codex mcp get` for the exact key. Its secondary TOML check catches duplicate
or differently cased keys, while unrelated file errors leave the command's
result intact. If the direct entry is absent, setup runs
[`codex plugin list --marketplace openai-curated-remote --json`](https://learn.chatgpt.com/docs/developer-commands?surface=cli)
outside the project with the same resolved `CODEX_HOME`. Codex may contact
its marketplace. Only an installed, enabled remote entry with the official
marketplace and `source.id` from the listing URL qualifies. The CLI's
`pluginId` and name are different identifiers. Setup skips direct registration
and points to ChatGPT for sign-in. Guidance remains a separate choice.

If the inventory takes longer than five seconds, detection reports
`probe_failed` and excludes Codex from the suggested install IDs. An explicit
install reports failure for Codex and skips its MCP and guidance writes.
Other selected tools can still install, including any skills they share with
Codex. Run `codex plugin list --marketplace openai-curated-remote` from
your home folder with the same Codex profile, wait for it to finish, then
retry setup. A retry checks the inventory
again. An unsupported command, nonzero exit or malformed result still falls
back to direct setup for compatibility with older clients.
Project setup, explicit `--local`, staged installs for other agents,
post-write verification and uninstall skip this lookup. GitHits never installs,
enables or removes the plugin.

The shared TOML editor patches only GitHits entries, including case variants
and descendant tables. It preserves unrelated source, comments, formatting,
BOM and line endings for user and project setup/removal. The existing parser
validates the result against intended settings before atomic write. There is
no whole-file rewrite fallback and no destructive TOML rewrite warning.
Config and managed instruction setup/removal resolve an existing file's canonical
path before atomic write, preserving dotfile-managed symlinks. Uninstall clears
a linked instruction target when only the GitHits block remains; it retains the
user-managed link. Ordinary empty instruction files are removed. Setup executors
own this policy; credential storage keeps its own write semantics.

Setup requires valid UTF-8 in agent configuration files and managed instruction
files such as AGENTS.md. Uninstall may decode invalid bytes with replacement
characters solely to confirm there is no GitHits entry or instruction block.
Only strictly decoded text can be edited. Setup
reports a dangling file or ancestor link and its missing target before creating
directories. Removal treats a missing target as unconfigured. Both operations
leave invalid text and dangling links untouched. File recovery messages give
the repair step and a retry command. Atomic writes retain existing Unix
permission bits even under a restrictive umask. New configs use mode 0600.

Pi setup picks one of two routes:

| Condition | User file | Project file | Entry options |
| --- | --- | --- | --- |
| `pi-mcp-adapter` installed, or Pi older than 0.99 or of unknown version | `mcp.json` in the Pi agent directory | `.mcp.json`, shared with Claude Code | User `lifecycle: eager`, `directTools: true`; project uses the shared shape |
| No adapter and Pi 0.99 or later | Same file | `.pi/mcp.json` | `exposure: direct` |

The agent directory is `PI_CODING_AGENT_DIR` or `~/.pi/agent`. The version
comes from `pi --version`, checked only after `pi list` confirms the adapter
is absent. Both clients read the version threshold, the project path and the
pinned adapter version from `piNative` and `piAdapter` in
`crates/githits/data/init-hosts.json`. `pi update` skips pinned packages, so
bump the pin when a newer adapter is verified. With the adapter, review and
detection disclose that changing the project entry also affects Claude Code.
Other scopes and unrelated server entries are preserved.

In preserve mode, Pi selects the transport from the MCP file independently
of adapter availability. If neither route is ready, setup is still required.
Installing the adapter leaves a canonical hosted or local entry intact. A
hosted user entry written for the other route stays hosted and gets the
options of the current one. A failed package check blocks installation even
when the file is already configured.

Pi user checks ignore the project section of `pi list` and diagnostics
about project settings. Project setup can use an adapter in either scope.
A positive package listing establishes presence. A failed list or a
settings warning for a relevant scope cannot establish absence.

Uninstall edits only the MCP files and never runs Pi. Other servers may use
the adapter, so neither client removes it or suggests removing it, even when
GitHits installed it. Project removal checks both project files.

## Configuration diagnostics

Both CLIs report file syntax errors with the path, format
and available one-based line and column. JSON and JSONC share the final
JSONC parser location. Omit the position when the parser supplies none.
Parser messages and YAML warnings can quote unrelated settings, so keep
them out of command output during detection, editing and verification.
Use [check recovery](init-setup-output.md#structured-and-human-output) for
preflight and verification. Direct agent command failures name the command
and retain its exit code and diagnostics.

## JSON and JSONC configuration edits

Setup and uninstall validate the root and server map before editing.
`json-server-edit.ts` uses `jsonc-parser` property spans and punctuation
tokens to edit only the named server. It reparses the result and compares
it to the intended configuration before the atomic write. The original BOM,
comments outside the replaced value, unrelated values, and final newline
are preserved. Missing or blank files start with two-space JSON and a final LF.

- Append to the existing server map or append a new map at the root. When
  the closing brace is on its own line, insert just above it with the last
  sibling's indentation. An empty map adds one level to the closing brace.
  Use the file's line ending and indentation unit, defaulting to LF and two
  spaces. Inline maps stay inline. Match the preceding separator's gap
  when present, otherwise follow the last member's colon spacing.
- Insert a missing separator at the preceding value's end, before any
  trailing comment. When the old last member has a trailing comma, keep
  that comma as the separator and give the added member a trailing comma.
- Replace the first matching property's key and value in place. Drop extra
  case variants. Removal drops each matching member and its following comma.
  If a removed suffix lacked a trailing comma, drop the last retained
  member's separator too. Remove a whole line only when no other content
  shares it. Keep the empty server map and its comments after last removal.

## Native remote configuration

Init uses the existing scope/path/server-key/name in each agent definition, replacing
only the selected GitHits entry with its native remote configuration. `URL`
below means the canonical `https://mcp.githits.com`.

| Agent | Remote entry or native user command |
| --- | --- |
| Claude Code | User: `claude mcp add --transport http --scope user githits URL`, retaining existing migration cleanup; project: `{type:"http",url:URL}` |
| Grok Build (Cursor) | Existing `{url:URL}` |
| Windsurf | `{serverUrl:URL}` at the existing Windsurf path; no successor product detection/path migration |
| Devin | `{transport:"http",url:URL}` |
| VS Code / Copilot, VS Code Insiders, GitHub Copilot CLI | `{type:"http",url:URL}` |
| Cline | `{type:"streamableHttp",url:URL}` at the existing user path |
| Codex CLI | User/project TOML: `url = "URL"`; user path honors `CODEX_HOME` |
| Pi | With the adapter, user: `{url:URL,lifecycle:"eager",directTools:true}`; shared project `.mcp.json`: `{type:"http",url:URL}`. Built-in client, either scope: `{url:URL,exposure:"direct"}` |
| Gemini CLI | User: `gemini mcp add --transport http --scope user githits URL`, retaining cleanup and honoring `GEMINI_CLI_HOME` for the settings base; accept native `{type:"http",url:URL}` and legacy `{httpUrl:URL}`; project writes `{httpUrl:URL}` |
| Google Antigravity | `{serverUrl:URL}` |
| OpenCode and Kilo Code CLI | `{type:"remote",url:URL,enabled:true}` |
| Hermes Agent | YAML entry `url: URL`, `auth: oauth`; user scope only |
| Zed and Junie | `{url:URL}` |
| Qwen Code | `{httpUrl:URL}` |
| Kiro | `{url:URL}` |
| Factory Droid | `{type:"http",url:URL}` |
| Amazon Q CLI | User JSON `~/.aws/amazonq/mcp.json`, `mcpServers.githits = {type:"http",url:URL}`; native uninstall is `q mcp remove --name githits` |
| Claude Desktop | Directory handoff only; retain legacy local setup descriptor solely for uninstall |

Verified host contracts (2026-10-20):

- Cline `ca7402c5`, `apps/vscode/src/services/mcp/schemas.ts:87-164`
  explicitly accepts the existing flat format as well as nested transport.
  Explicit `streamableHttp` is required; URL-only defaults to SSE. Keep the flat
  supported format rather than migrating the host's whole config.
- Current public [OpenCode MCP documentation](https://opencode.ai/docs/mcp-servers/)
  uses the existing direct `mcp.<name>` map with remote type, URL, and enabled
  state. Another source directory has a newer nesting shape; do not mistake
  that unrelated/unreleased surface for a requirement to migrate existing setup.
- Codex `e18a20d6`, `codex-rs/cli/src/mcp_cmd.rs:453-490` writes the
  entry and immediately awaits browser OAuth from `mcp add --url`. Local
  Remote user setup therefore uses
  the existing TOML executor at `CODEX_HOME/config.toml`, or
  `~/.codex/config.toml` when the environment value is absent/empty; project
  setup keeps `.codex/config.toml`. Preserve sibling settings and preserve surrounding comments/formatting through the shared TOML editor
  described above. Do not run native remote add or manufacture
  a bearer-token variable to suppress OAuth. Report `codex mcp login githits`
  separately. `codex-rs/utils/home-dir/src/lib.rs:13-60` confirms the override
  and default; resolve relative overrides against the working directory, as
  native filesystem paths do. Existing setup creates the config directory if
  needed; no independent Codex-home validator/framework is needed. Keep local
  stdio add and native uninstall unchanged. Regression cases cover default,
  nonempty/empty override, existing siblings, exact remote match, disabled
  state, and no native add or login call during hosted configuration.
- Kilo `5cc65d12`, `packages/sdk/js/src/v2/gen/types.gen.ts:2481` and
  `packages/kilo-docs/pages/automate/mcp/using-in-kilo-code.md` confirm its CLI
  direct map and remote entry. Do not use editor-extension formats.
- Pi adapter `1c7a84d4`, `docs/configuration.md` confirms Pi-owned `mcp.json`
  and shared `.mcp.json`; `docs/auth.md` confirms URL-only OAuth discovery.
  No explicit auth property is required in the shared Claude/Pi project entry.
- Amazon Q `15cc8f3c`, `crates/chat-cli/src/util/paths.rs:59-61` confirms
  `.aws/amazonq/mcp.json`. Its add command requires a local executable, so remote
  setup writes that existing global map instead; `mcp remove` handles the same
  map (`crates/chat-cli/src/cli/mcp.rs:256-260`); its RemoveArgs requires
  `--name githits` (`:211-214`), correcting the existing positional invocation. This is the same legacy global
  source existing local init already uses, not a new caller constraint.
- Gemini `76e4d7c0`, `packages/cli/src/commands/mcp/add.ts:17-153`
  confirms native add only writes configuration and returns, without starting
  OAuth. Current native HTTP output is `{type:"http",url:URL}` whereas legacy
  `httpUrl` remains supported. The user remote file check accepts either native
  HTTP representation at the canonical URL, rejecting SSE, conflicting values,
  malformed or disabled entries; project writes its existing `httpUrl` shape.
  Both supported representations have regression coverage for native add idempotency. User probes follow the native `GEMINI_CLI_HOME` settings base; project paths stay project-relative.
- Official Junie docs confirm URL entries and the existing scope paths.
  Official Droid docs confirm HTTP config and OAuth. Existing Windsurf scope
  stays explicit; the redirected successor docs' path is not adopted.

Remote sign-in actions belong to init host adapters: recent Claude Code user
setup supports `claude mcp login githits`, with `/mcp` for older/project setups;
Grok Build desktop Customize > MCPs, TUI `/mcps` and legacy Cursor CLI login, `codex mcp login githits`
for direct Codex entries, ChatGPT **Connect** for the official plugin,
`/mcp` in Antigravity CLI (`agy`), Gemini
`/mcp auth githits`, Pi `/mcp-auth GitHits` with the adapter or
`pi mcp login GitHits` with the built-in client, OpenCode/Kilo native MCP auth,
and the other hosts' documented MCP Authenticate/Authorize action. Every remote
structured instruction ends with a new-session/tool-discovery check; human
completion shows authentication actions and a troubleshooting link. No CLI auth
result proves remote readiness. Preserve exact host/server-name spelling.

### Gemini CLI user guidance

`GEMINI_CLI_HOME` selects the directory containing `.gemini/GEMINI.md`,
`.gemini/settings.json` and `.agents/skills`. An empty or unset value uses the
OS home. Relative values resolve from the working directory. Both setup
routes, repair and removal use the active profile. Project guidance remains
relative to the project. Antigravity keeps its own paths.

Verified on Windows with Gemini CLI 0.74.1 in disposable homes. With distinct
skills and instructions in each home, `gemini skills list` showed only the
custom skills and read the custom instructions. Removing the custom files
did not make the CLI fall back to the standard files. Unsetting the override
restored standard discovery.

Setup leaves the standard files in place when switching profiles. Other
hosts can still use them. Local MCP startup checks the active Gemini skill
directory alongside the usual shared roots and updates only eligible
existing GitHits skills.

### Hermes YAML configuration edits

Setup and uninstall use the YAML parser's source ranges to edit GitHits in
`mcp_servers`. They preserve unrelated settings, comments, quoting, the BOM
and the file's line endings. New entries go at the end of the mapping before
footer comments. Block mappings use the first nested block's indentation
(default two spaces). Flow mappings keep their trailing comma convention.
When replacing a quoted key in compact JSON-style YAML, separate its new
plain key and flow value with a colon and space. A block entry ends after its
last field and any comments indented deeper than the server key. Those
comments go with the entry during replacement or removal. Comments aligned
with server keys stay in place. Preserve trailing newlines in neighboring
literal and folded strings (`|+` and `>+`) when deleting a server.
Removing the last server leaves an explicit empty mapping. Block mappings
become `{}` and flow mappings keep the spacing inside their braces.
The editor parses the result and compares it with the requested change before
writing. Edits that would also change an alias elsewhere leave the file intact.

## Supporting MCP guidance

Guided MCP setup writes a managed GitHits block into each selected agent's
instruction file. `crates/githits/data/init-guidance.json` owns both block
variants for the TypeScript and native init:

- `block` (MCP setups) says to use GitHits first for public dependency code and
  docs, including installed dependencies, and for examples, research, package
  data, vulnerabilities, changelogs, upgrade reviews and version diffs. Agents
  load `githits-mcp`, or call `quick_start` once per session if it is absent.
- `cliBlock` (direct CLI setup) says to use the GitHits CLI first and to load
  `githits-code`, with `githits-package` for package questions.

Both continue with the same two paragraphs: treat GitHits as the dependency checkout and keep lookups within the
normal workflow; when GitHits is unavailable or lacks the content, use another
source and state the gap, and inspect project, private or modified code and
local diagnostics locally. A tree has one GitHits block per file. MCP setup
replaces a CLI block; CLI setup never replaces another block, so a configured
MCP block wins. The VS Code user file uses `vscodeHeader` or `cliVscodeHeader`
accordingly; replacing the block also swaps a header that is exactly the other
GitHits header, and uninstall deletes that file when only either header
remains. Other instruction files never treat a header as disposable.

Rerun guided `githits init` with the intended agents selected to replace an
older managed block. Local MCP startup refreshes eligible installed skill
content, but does not update agent instruction files.

Detection, setup and removal match whole marker lines with LF or CRLF.
An exact standalone `<!-- githits -->` line is reserved even inside a
Markdown code fence. The first complete pair owns its text. Setup inserts before a lone marker,
leaving that marker untouched. Older setup could append a block after an
orphan. For exactly three markers, prefer the last pair if only it contains
a shipped block. Keep the SHA-256 digest of each outgoing block body in
`historicalBlockHashes` (MCP) or `historicalCliBlockHashes` (CLI) in
`crates/githits/data/init-guidance.json` when changing a current block. Hash the exact UTF-8 body without marker lines
or a final newline.

Uninstall removes the managed block and preserves the remaining instruction
content, including the BOM, blank lines, Markdown hard breaks and final
whitespace. Remove at most one preceding blank separator at EOF or before
a blank line. Keep the paragraph break before following text. If only
whitespace or the GitHits-supplied file header remains, uninstall deletes
the file unless it is a link or the destination of an instruction link in
the same scope. Even if the linking agent was omitted, keep the target
empty so the link still works on the next setup.

Remote MCP docs and setup help recommend the `githits-mcp` skill. The skill
carries the stable quick-start guide, so a skill-loaded agent skips the
`quick_start` call. Plain MCP clients use `quick_start` as the fallback
for shared routing, scope, output, and safety guidance because clients expose
server-level MCP instructions inconsistently. Every evidence descriptor repeats
that same session prerequisite, with no tool-specific exceptions. The stable
skill copy is kept byte-for-byte aligned with `buildMcpQuickStart()` in
`packages/mcp/src/mcp/instructions.ts`; runtime-only local appendices are
excluded and do not change when `quick_start` is called.

### Selection wording validation (2026-10-02)

The earlier GitHits-first wording addressed a user-reported `gpt-6.1-sol`
session that skipped GitHits for public documentation. The user reported that
expanded wording caused the retest to load the skill and call GitHits.
The initial compact wording was then checked with existing full-guidance,
neutral-intent workloads; the workloads did not explicitly request GitHits.
After replacing "public OSS" and "evidence" with the approved "when looking up
OSS code, docs, examples, packages, or dependencies" sentence, the same three
candidate canaries were rerun with that final wording.
The baseline was a `git archive` of `564e6b6`, with the same measurement harness
and canonical MCP skill as the candidate.

| Agent/workload | Old nudge | Initial compact nudge | Final nudge |
|---|---|---|---|
| `gpt-6.1-sol`, high reasoning, `express-router.md` | Success; 8 logical MCP calls | Success; 7 logical MCP calls | Success; 10 logical MCP calls |
| `gpt-6.1-sol`, high reasoning, `package-overview-vulnerabilities.md` | Success; 2 logical MCP calls | Success; 2 logical MCP calls | Success; 2 logical MCP calls |
| Claude Opus 5.5, `express-router.md` | Not run | Success; 2 observed `grep` requests | Success; 2 observed `grep` requests |

All eight runs loaded `githits-mcp` before their first external lookup, used
GitHits without `quick_start` or web lookup calls, and had no reported isolation
violations. Final reports stated success with high confidence; these are agent
self-reports, not graded usefulness. The Codex traces and normalized metrics
agree on completed calls; Claude's logical-call count and usage were unknown in
the metrics adapter, so its two requests were checked directly in the trace.

These canaries show no observed selection regression. The old nudge also worked
in both Codex cases, so they do not demonstrate an improvement or reproduce the
user's ordinary-session failure. The harness deliberately isolates guidance
and registers GitHits; that environment differs from a normal workspace.

## Skill catalog and active roots

The local-first profile and plugin packages use these four canonical skills:

- `githits-code`
- `githits-mcp`
- `githits-onboarding`
- `githits-package`

The remote profile requests only `githits-mcp` plus existing managed instruction
blocks at verified targets, preserving pre-existing extra/CLI skill files.
Some hosts support skills without an instruction block; Amazon Q has neither
target and reports `guidanceStatus: "not_supported"` while MCP remains installable.
Mixed preserve-mode profiles sharing a skill root take the union by target
file path, independently of selection order.

Each declared skill includes every packaged file: code uses
`references/code-and-docs.md`, package uses `references/package.md`, and
onboarding uses `references/troubleshooting.md`. Each skill setup owns its
catalogued files as a unit. The shared source reader loads all files from one
packaged source directory, and setup/status/uninstall use that same catalog.
A missing reference is repairable guidance. Removal cleans empty directories
while retaining unrelated files. The package-tree contract test catches
undeclared files. Init selects skills; the existing executor owns file lifecycle.

The runtime catalog is defined in `src/commands/init/guidance-assets.ts` and
is checked for parity with plugin packaging. Missing files are repaired;
only installed `githits-mcp` receives local metadata outside its canonical
payload. The other skill files use the existing unmarked installer path. Shared
roots are deduplicated when multiple selected agents use the same directory.

| Agent group | User scope | Project scope |
|---|---|---|
| Grok Build (Cursor), Windsurf, VS Code/Copilot, VS Code Insiders, GitHub Copilot CLI, Devin, Codex CLI, Pi, Gemini CLI, OpenCode, Zed, Junie, Qwen Code, Kilo Code, Cline | `~/.agents/skills/` | `.agents/skills/` |
| Claude Code | `~/.claude/skills/` | `.claude/skills/` |
| Kiro | `~/.kiro/skills/` | `.kiro/skills/` |
| Factory Droid | `~/.factory/skills/` | `.factory/skills/` |
| Google Antigravity | `~/.gemini/config/skills/` | `.agents/skills/` |
| Hermes Agent | `~/.hermes/skills/` | not supported |

## Installed MCP Skill Lifecycle

The root `skills/githits-mcp/SKILL.md` and packaged plugin copies remain
canonical and unmarked. Direct `githits init` adds one
`githits-managed-skill` comment immediately after the YAML frontmatter closing
delimiter in the installed `githits-mcp/SKILL.md` only. The comment records the
writing CLI version and a SHA-256 checksum. Its format is:

```text
<!-- githits-managed-skill v1 version=0.26.0 sha256=<64 lowercase hex characters> -->
```

The version is illustrative, not a proposed release version. The checksum
covers the exact canonical UTF-8 file, including frontmatter, whitespace, and
its final newline, excluding only the inserted marker line and its newline.
Removing one valid marker recovers the original bytes; the other three skill
files are not marked. The checksum detects edits, not authenticity: it is not a
signature or authorization boundary.

Init's configured check and setup early return accept a single correctly placed
marker when its checksum verifies and the stripped payload matches the bundled
skill. Equality ignores the marker's writing version, so identical managed
content remains configured across CLI upgrades without a marker-only rewrite.
Explicit init enrolls an unchanged unmarked installation and keeps its existing
overwrite policy for differing content.

The TypeScript and Rust local MCP startup updaters inspect existing
`githits-mcp/SKILL.md` files in the shared init map's user and project
directories. They also check `$GEMINI_CLI_HOME/.agents/skills` when the
override is set. They resolve project paths from the startup working
directory (`cwd`). They skip historical Cline and Junie migration paths,
plugin caches and other skills. They never walk parent directories, look
for Git roots or create missing directories or files.
Symlinked homes and active roots are allowed, including intentionally owned
dotfiles roots. A directory or file alias is accepted only when its resolved
skill file equals an expected destination under an active root. Resolved
destinations are deduplicated and updates target the resolved file, preserving
the alias links. Escaping aliases and non-regular files are skipped. Hosted or
plugin-only MCP launches do not invoke the local updater.

An unmarked exact current payload is left byte-identical. A fixed set of 25
verified pre-feature SHA-256 hashes bridges known older unmarked installs;
unknown unmarked content is preserved. The hashes and fixture payloads were
verified on 2026-10-01 against all 44 published npm releases from 0.6.0 through
0.25.1 and the available release tags; [npm registry provenance](https://registry.npmjs.org/githits)
is retained here. The fixture keeps per-version payload bytes and hashes. A
marked payload identical to the bundled skill is silent regardless of writing
version. A different payload is refreshed only when its writing CLI version is
older than the running CLI. A different same-version payload is preserved
silently; a different newer-version payload is preserved with a short warning.
Malformed, duplicate, misplaced, unsupported, or checksum-mismatched markers
are preserved.

Maintenance runs after ordinary startup dependency validation and before the
local MCP server connects. Each unavailable base produces a warning without
its path. A deleted working directory skips project maintenance and any
relative Gemini home. Absolute Gemini homes and other readable user roots
remain eligible. Other policy and IO failures also produce sanitized stderr warnings
and do not block startup; stdout remains reserved for MCP protocol output.
The startup factory also catches unexpected maintenance failures; even a
maintenance warning failure cannot prevent the server from connecting.
Before replacement, the updater rereads the file and requires it to match the
inspected bytes, then uses the existing atomic replacement helper.
That final check narrows but cannot eliminate a manual-edit or competing-launch
race before rename; the lifecycle makes no stronger concurrency guarantee.
Startup changes the file on disk only: agents that loaded it earlier in the
session do not hot-reload and need a new session to see refreshed content.

See [configuration](config.md#local-mcp-skill-update-policy) for the opt-out
and persistent `skills.auto_update` setting.

Implementation references:

- `src/commands/init/guidance-assets.ts` owns the canonical skill and active-root map.
- `src/services/mcp-skill-content.ts` owns marker parsing, checksums, and version decisions.
- `src/services/mcp-skill-update.ts` owns startup scope, alias checks, reread, and replacement.
- `src/services/mcp-skill-history.ts` and
  `src/services/fixtures/mcp-skill-history.json` hold the fixed hashes and
  verified payloads.
- `src/services/mcp-skill-content.test.ts` checks that the 25 fixture hashes
  match the unique legacy array.
- `src/services/skill-config.ts` owns the local update policy reader.
- `crates/githits/src/mcp_skill.rs` owns native startup maintenance.
  Both hosts consume the active roots and legacy hashes in
  `crates/githits/data/installed-mcp-skill.json`. The native host shares
  raw config lookup with auth and keeps each section's validation separate.

The shared root is intentionally visible to every compatible agent that reads
it. The Ready/Next Steps output says this explicitly for successful or already
configured shared-root guidance. Agent-specific managed instruction blocks
remain separate targets and are written only for selected agents.

## Cline and Junie migration

Cline and Junie now use the shared `.agents/skills` root. Historical cleanup
targets are only the exact CLI-owned files
`<scope>/.cline/skills/githits-mcp/SKILL.md` and
`<scope>/.junie/skills/githits-mcp/SKILL.md`; unrelated skills, directories,
plugin payloads, and managed instruction blocks are preserved.

Setup writes skills through valid file links and rejects a missing link
target before writing that skill. Interactive CLI skills retry interactive
setup without asking the user to install MCP. Uninstall removes selected
skill file and directory links themselves, including dangling links, and
preserves the linked copies. A linked directory without any owned file is
left alone. Protect every alias required to reach a retained skill, including
the verified shared copy when a historical parent folder points to it.

Guided setup writes and verifies its requested skill subset before removing a
historical file. If active installation or verification fails, the historical
file remains. If cleanup fails, the active set remains usable and the exact
failed historical path is reported with a generic reason. Missing historical
files are successful no-ops. `--no-guidance` leaves historical files untouched.
After successful cleanup, another guided run is a no-op for that migration.

## Uninstall and reporting

The canonical command is `githits uninstall`; `githits init uninstall` remains
a compatibility alias with identical `--yes`, `--project`, and
`--keep-guidance` behavior. The alias inherits only `--yes` and `--project`
from `init`. It rejects setup options on either side of `uninstall` before
scanning or changing files. In particular, `--install-agents` cannot limit
removal to a subset of tools. Recovery commands preserve scope and guidance
choices and omit `--yes` on invalid input.

Before any removal, compare the resolved config file, server map and
case-insensitive server name. A selected tool cannot remove an entry shared
with a retained tool. Selecting both authorizes the shared edit. Project
removal rejects the home directory and entries shared with user config,
including with `--yes`. Project removal preserves guidance when editing it
would change user files, including managed instructions linked in either
direction and skills under a shared parent. It names the linked file or
folder. A project-only skill file or skill directory link can still be
unlinked without editing its destination. Other project files remain
eligible for cleanup. If guidance cleanup fails after a tool selection, give
manual repair instructions for the affected file and keep `--keep-guidance`
on any config retry. Otherwise a later run after the last MCP removal could
clean guidance for every tool.

Without `--keep-guidance`, interactive user
uninstall best-effort removes active and historical guidance only for selected
tools. It retains a shared skill or managed-block target when any unselected
detected tool could use it, and retains a selected tool's guidance when its MCP
removal fails. Non-interactive `--yes`, project uninstall, and user uninstall
with no configured MCP targets clean the chosen scope subject to the
project protections above. Cleanup removes all four active skill directories' declared files and the exact
historical Cline/Junie files while preserving unrelated files and directories.
The `--keep-guidance` option preserves active and historical guidance.
CLI-only installs are cleaned when no MCP configuration remains. In mixed
installs, existing selection/shared-root protection still applies: guidance for
unselected or non-MCP-configured agents can be retained while another agent's
MCP configuration is removed. This uses the existing protection rules and no
separate CLI ownership state.
When cleanup removes a shared root, the result warns that every compatible
agent reading that root is affected.

Human output lists created, updated, unchanged, removed, and failed skill files
accurately. Uninstall failure reasons are sanitized while failed target paths
remain visible; only native may summarize unchanged user guidance in one row.
Configured, already-configured, and failed counts appear in Install and verify
before Ready/Next Steps. Natural-language init/uninstall prose wraps at the
terminal width (80-column fallback, 40-column minimum); JSON, standalone
copyable command lines, paths, and change rows remain byte-stable and
unwrapped, while inline commands in prose may wrap.

## Public skill and release boundary

The public `skills/githits-onboarding/SKILL.md` was reviewed in this feature
branch: it contains no `init uninstall` reference and its existing description
is host-neutral. It is intentionally not edited here. Behavior-dependent
changes to the published onboarding skill are made on the release branch only
after the corresponding CLI behavior is included, so `skills.sh` does not
advertise unreleased behavior.

## Key references

- `src/commands/init/init.ts` — selection, transport, authentication, output,
  migration, and uninstall orchestration.
- `src/commands/init/guidance-assets.ts` — four-skill runtime catalog.
- `src/commands/init/agent-definitions.ts` — Pi and Codex host behavior.
- `src/commands/init/setup-format.ts` — human prose wrapping and change rows.
