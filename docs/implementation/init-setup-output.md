# Init setup/uninstall change reporting

## Purpose

`init` and the canonical `uninstall` command make setup auditable by reporting
what changed at each selected target. `githits init uninstall` remains a
compatibility alias for `githits uninstall`. The [native setup engine](native-init.md)
produces the same change rows from the operations it executes.

## Structured and human output

`src/commands/init/setup-format.ts` owns the shared display primitives:

- `SetupChange` and `UninstallChange` describe the operation actually performed
  on each config file, command, skill file, or managed instruction block.
  Config-file changes are `created`, `updated`, or `unchanged`; command changes
  are `ran` or `unchanged`; skill removal is `removed`.
- `ChangeRow` and `renderChangeRows` align fixed-width columns using visible
  text widths, so ANSI styling does not affect alignment. Paths are collapsed
  relative to home and the current project for display.
- `wrapInitProse` is pure and used only at the init/uninstall human-prose
  boundary. It wraps natural-language lines at terminal width with an 80-column
  fallback and 40-column minimum, preserving indentation and hanging bullets.
  Scan and review keep host names together. Backtick-delimited commands,
  standalone paths, command lines and JSON stay intact. Long install failure
  messages wrap below the change row.

Setup handlers preserve partial changes and verification failures. Composite
setups report each executed step and synthesize unchanged rows only for steps
that were already unnecessary. A failed outcome keeps visible changes and a
failure row; it never fabricates a successful cleanup row.

The install report prints per-target changes first, then configured,
already-configured, and failed counts in the Install and verify section.
Only failed MCP targets count as failed tools. A guidance failure keeps its
own row and still makes setup exit 1, even if every MCP target succeeded. The
Ready/Next Steps section follows those counts and contains readiness, host
sign-in and reload guidance. Show the new-session reminder after a command
ran or a file changed, including hosted setup and failed verification. Omit
it when every operation was unchanged. Section headings are unnumbered
because steps vary by route and existing configuration.

Guided and `--yes` review show one “Skills and instructions” row with
the selected tools in catalog order. Show “none” when the final selection
has no guidance targets, including opt-out and verification-only runs.
This row describes the selection, even if some files are already current.
Use lowercase “none” for both empty lists. In review, name the tools
beside each transport only when the selection mixes local and hosted MCP.
The post-install summary still names the tools for each MCP server.

Before confirmation, review names any existing GitHits entries being replaced
and warns that their custom settings are removed; unrelated servers are retained.
It never displays configuration values.

After selection, the MCP summary groups the actual local and hosted targets.
In terminal and staged text, indent the summary checkmark two spaces and
leave one space before the text. Align wrapped lines with the text, with
or without color.
Hosted connections use https://mcp.githits.com; each host owns OAuth and the
new-session tool-discovery step. CLI login only applies to local integrations.
Hosted MCP sign-in steps name a single pending tool in the heading.
For multiple tools, group the actions under bold tool names. Indent
instructions and show CLI commands on their own lines. Mixed hosted and local runs group local
authentication under GitHits CLI. The troubleshooting link follows all sign-in
actions. Blank lines separate tools, and the layout also works without color.
Grok Build (Cursor) shows separate sign-in steps for the desktop app,
terminal UI and legacy Cursor CLI. Terminal users first run `grok inspect`
to confirm GitHits comes from `.cursor/mcp.json` before using `/mcps`.
The root `TROUBLESHOOTING.md` covers native terminal configuration and
legacy CLI verification. Structured output keeps the legacy command fields
alongside the sign-in instructions. Configuration is never presented as proof of
hosted readiness. Shared skill-root visibility belongs in the installation
report before Next Steps.

Claude Desktop directory actions are shown in a separate external-action group,
with https://claude.ai/directory/githits. They are not automatic installation
successes/failures. Staged output reports `manual_action_required`,
`manualAction`, and `manualActionIds`; manual targets are excluded from
`installableIds` and `actionableIds`. Explicit staged Desktop requests return
the same handoff. Existing local Desktop config is retained during init.

Detection reports `disabled` and `probe_failed` with a recovery `reason`.
Invalid UTF-8 and dangling file or folder links report the affected path
and the specific repair. Detection treats a dangling link as a failed
check because setup cannot write through it. Uninstall still treats the
missing entry as absent. These targets keep their independent guidance status but are excluded from
both ID lists and suggested commands, even when guidance needs repair.
A scan with only blocked or manual targets gives the recovery or handoff
without a configured claim or authentication review. Mixed scans name only
configured tools in that claim. Guided setup leaves disabled tools and tools
with failed probes unchecked and shows the reason and recovery. Explicit
selection, staged install requests and `--yes` report a failure for each
blocked target. Unknown init actions honor `--json` with an `INVALID_ARGUMENT` error on stderr.

Use the original failed check, including an alternate transport or a Pi
check between steps. Keep the reason neutral when the cause is unknown.
Recovery names the failed command or file, including the format and safe
parser position when available. It never includes probe output or config
contents. Codex checks use JSON internally, but recovery recommends the
masked `codex mcp get githits` from the home folder. Retry commands follow
a blank line two spaces deeper than the message in text and a single
newline in JSON. When verification fails after a change, staged setup
keeps the recorded changes and asks the user to check the result before
signing in. The JSON `auth.reason` uses the same advice.

Staged output reports top-level setupProfile (`remote`, `local`, `preserve`)
and per-agent effective profile/transport. Explicit selectors survive every
suggested install/verification command. When only Grok Build succeeds,
staged auth keeps `managed_by_cursor`. Other hosted-only targets report
`managed_by_host`, and mixed runs include per-host `remoteAuth` steps. When MCP
setup is needed, the top-level `auth` describes only usable requested setup targets.
If all requested changes failed, `auth` is `not_applicable`. Unchanged hosted
connections still get their own sign-in steps. Manual Claude Desktop handoff
appears as an external action without a successful install row.
The verification command is printed on its own line. Invalid token overrides
return `not_checked` with a reason and no login command. Configuration errors
while checking a saved sign-in also return `not_checked` and `required: null`.
The reason and instructions identify the correction and give the command to
check sign-in. This checks the current session in the installed host. It
only retries refresh after expiry. A still-valid session can therefore
show as authenticated after an early refresh failed. A native Linux
certificate error describes the setup process. The npm command uses
Node's trust settings. Installation results and hosted instructions remain intact.
Proxy and endpoint validation waits for a refresh, including when a new
MCP URL selects an empty store. A refreshed session
that could not be saved requires `login --force` because plain login can
still see the previous session. An unchanged
local target selected alongside remote setup does not trigger local sign-in;
guidance-only repair retains the same no-local-CLI-auth behavior.

## Guided hosted sign-in

Human interactive setup checks the selected usable hosted connections after
configuration, including a no-change rerun after skipped sign-in. Native command
capabilities are checked before authentication status. Claude Code user-level
setup, Codex, Kilo and OpenCode versions exposing the dedicated auth-status
subcommand can participate. Unknown, unsupported and in-app-only connections
remain manual, with instructions at the end. Claude project-level sign-in stays
manual because an unapproved project entry can make native checks report a
user-level entry instead.

Init offers **Sign in now** or **Show instructions**, then displays each command
and offers **Run command** or **Skip this tool**. Each login needs its own consent;
commands run sequentially in the user's terminal. The host owns its browser
flow and credential storage. A zero exit code alone is not sign-in success:
init rechecks native status before removing that tool's instructions. These
checks establish host-reported authentication, not tool availability in an agent
session. Skipped or failed sign-ins do not make a successful config write fail.

`src/commands/init/host-auth.ts` owns native capabilities, command context and
consent sequencing; `host-auth-status.ts` classifies captured native status output
without exposing it. `ExecService.execInteractive()` owns inherited terminal
execution and temporary parent SIGINT handling. User-level checks and commands
share an isolated temporary cwd to exclude project overrides; supported relative
home/config path overrides are made absolute against the original cwd in child-only
environment values. Claude's check additionally requires the user scope and
canonical endpoint and stays manual under managed-exclusive MCP configuration.
No host token file is read or copied by GitHits.

Ctrl-C during the native command stops the sequence on signal termination,
exit 130 or Windows STATUS_CONTROL_C_EXIT (0xC000013A). An interrupt during
the initial capability or status checks or a new interrupt during the
post-login status check cancels the checks and the sequence.

On Unix, the native CLI uses a `signal-hook` flag scoped to the initial
checks and a fresh flag for each post-login recheck.
Tokio broadcasts pending signals when its runtime processes the signal
pipe. A newly subscribed listener can therefore receive a Ctrl-C that the
previous command already handled. The flag records SIGINT at delivery and
is unregistered when the check ends, including cancellation. The parent
and host retain the same foreground group so the host can use the terminal
immediately. A handled interrupt followed by an ordinary failure still
gets a status check and leaves the next command available for consent.

TypeScript passes an AbortSignal through the initial checks and a fresh
one to each recheck. Node can report child closure before dispatching a
queued SIGINT. After each captured help or status command, the host adapter
yields to the event loop with its listener still active before deciding
whether to proceed. Each scope removes its SIGINT listener in a finally
block before returning control to a prompt or foreground login. On abort
it closes the capture pipes even if a descendant inherited them after
the launcher exited. On Unix it waits for the captured process to close
within the existing deadline.

On Windows the native CLI runs read-only host commands in a job object that
stops the process tree on timeout or cancellation. The probe completes when
the launcher exits and its output pipes close. A helper with independent
stdio can keep running after a successful probe. For executable discovery
both clients call the system `where.exe` directly, avoiding a separate shell and job
for every path lookup. TypeScript calls the system
`taskkill.exe` with `/T /F` while the launcher is still running, allowing
up to three seconds before resuming setup. The CLI waits up to two more
seconds before exit so cleanup can finish. If the utility fails or reaches
its five-second limit, the CLI stops the launcher directly.
An already exited launcher or a restricted system can leave descendants
running, so temporary directory cleanup remains best effort. Interactive
sign-in commands keep their normal foreground process handling.
Both hosts keep installed configuration and print the remaining sign-in
instructions.
A host that consumes Ctrl-C itself and exits with another failure code remains
unresolved and proceeds to the next explicit command selector. On Windows a
`.cmd` shim may ask **Terminate batch job (Y/N)?**. The process service restores
the terminal mode after the child exits, then removes its signal listener.
On macOS/Linux it snapshots and restores exact POSIX terminal flags using the
standard `stty` command; if that snapshot is unavailable, sign-in stays manual.
Windows uses the native console-mode API.

`--skip-login` and `--yes` leave hosted authentication manual. Detect/staged
install/JSON and non-TTY paths never start this flow. Structured instructions
retain their existing compatibility contract.

When the keychain is unavailable during the saved sign-in check,
terminal setup reports the read failure in Sign in. Next Steps
lists the keychain, automation and plaintext file options once. The
settings path reflects the active configuration directory. When the
shell selects keychain storage, the file option explains how to change
that override. The TOML example updates an existing auth section in
place. A failed file save retains the OS reason and a lock timeout
retains its recovery instructions.
An expired callback offers a fresh login with the original browser and
port choices. Repeating setup may skip sign-in after the files were written.

Terminal setup shows an invalid token override in Sign in and
suggests `npx -y githits@latest auth status` after correcting the setting.
When a refresh or completed browser sign-in cannot be saved, setup
owns the storage warning and
shows the reason once in Sign in. Next Steps gives
`npx -y githits@latest login --force` for use once storage works.
Setup never reports Ready for these failures. Invalid overrides and
unsaved refreshes proceed to installation without retrying sign-in.
Apply token and storage precedence before checking the selected setting.
Guided and unattended terminal setup skip sign-in when `GITHITS_AUTH_STORAGE` or the
selected `auth.storage` setting is invalid, including non-string TOML
values. Explain the accepted values and how to sign in after correcting
the setting. Continue installation without a retry prompt and name the
setting again in Next Steps. Both login commands keep the selected `--no-browser` and
`--port` options for remote sessions. Read failures still allow retry.
Guided setup still offers Retry, Continue and Cancel after an unavailable
keychain, expired browser link or failed final save. Only Continue carries
the corrective action into Next Steps, including failed installs and CLI
skills. An ordinary failure shows its advice before the prompt. Other callers
still receive the ordinary storage warning. JSON remains exclusive to
detection and staged installation.

## Guidance reporting

Remote guided setup converges only `githits-mcp`; local-first converges all
four canonical skills (`githits-code`, `githits-mcp`, `githits-onboarding`,
`githits-package`). Existing extra skills survive installation. Shared roots
are deduplicated by target path, so mixed preserve profiles request the union.
Agent-specific managed blocks are written only at verified selected targets.
Hosts without a guidance target report that limitation rather than claiming
an instruction write.

Guidance outcomes enumerate created, updated, unchanged, removed, and failed
skill installations. Guidance-only repairs do not mutate MCP or start local CLI
authentication. Human setup can separately offer hosted sign-in for those usable
selected connections. During user
uninstall, TypeScript omits unchanged guidance and absent tools from the
results. Native can summarize unchanged guidance in one line. Removed files
and failed paths remain individually visible. Failure reasons are
sanitized; the target path is retained. Guidance contributes to the overall
failure status but not MCP agent counts.

In TypeScript, guidance failures name each affected path once and distinguish
read failures, update failures and invalid UTF-8. A single repair command
preserves the original scope and consent flags. After a picker selection,
manual cleanup instructions replace a broader guidance retry, even when
the last configured tool was removed. A remaining
config retry uses `--keep-guidance`.

## Uninstall UX

User uninstall uses the same selection model as install: configured tools are
preselected, the user deselects tools to retain, and the selection is the
consent. `--yes` removes all configured user-level MCP targets. Project
uninstall deduplicates project config paths and asks for confirmation only
when there is something to remove. A project containing only guidance
protected by user links lists the kept paths and reports that there is
nothing to uninstall. An interactive preview names only configured paths. Neither host lists
skipped config paths. The
TypeScript CLI aligns changed config and guidance rows and ends successful
removal with a single item count. A skill and its references count as one
item even if partial cleanup leaves multiple file rows. Removing a reference
alone does not hide the skill from other tools.

Without `--keep-guidance`, interactive user uninstall best-effort removes the
active and historical guidance targets owned by the selected tools. Guidance
usable by any unselected detected tool is retained, including a shared skill or
managed-block target also used by a selected tool. A selected tool also retains
its guidance when its MCP removal fails. Non-interactive `--yes`,
project uninstall, and user uninstall with no configured MCP targets continue
to clean the chosen scope. Project cleanup skips guidance whose removal
would change user files and names the linked paths. Cleanup removes
all four active skill files plus only the historical CLI-owned files
`<scope>/.cline/skills/githits-mcp/SKILL.md` and
`<scope>/.junie/skills/githits-mcp/SKILL.md`; including CLI skills present before remote setup; it preserves unrelated skills,
directories, plugin payloads, and credentials. `--keep-guidance` preserves both
active and historical guidance. When cleanup removes a shared skill
root, the output warns that every compatible agent reading that root is
affected.

Missing files are successful no-ops. A historical Cline or Junie file is
removed only after the requested active shared skill subset has been written and
verified; if active setup fails, the old file remains. A cleanup failure keeps
the active set and reports the exact old path with a generic reason. Later
targets continue after an individual failure.

## Key references

- `src/commands/init/init.ts` — selection, transport summaries, guidance, and
  install/uninstall orchestration.
- `src/commands/init/setup-handlers.ts` — setup and uninstall executors.
- `src/commands/init/setup-format.ts` — structured changes, rows, and prose
  wrapping.

Claude connector disconnection belongs to Claude's UI. CLI uninstall removes
only legacy Desktop local config and the normal verified guidance targets; it
does not claim to disconnect that account-level connector.


## Command display and removal results

Both hosts pass each Amazon Q launch argument with its own `--args`
flag. The fixed launch arguments need no shell quoting, so the preview
can be pasted as displayed. Both `q` and `qchat` use the same arguments.

After a tool reports successful removal or says the entry was already absent,
check its effective configuration again. If GitHits is still listed or the
check fails, report incomplete removal and exit nonzero. Name each remaining
entry and its check, then show one retry command for those entries.

When `codex mcp remove githits` succeeds and prints exactly
`No MCP server named 'githits' found.` on standard output, the command change
is unchanged. Uninstall checks the effective configuration again. If the
entry is absent, TypeScript omits it like other absent tools. Native reports
“not configured” without a command detail. An entry still active in another layer fails
verification.

## Partial failures

The interactive picker leaves disabled entries and failed probes unchecked.
Keep the reason in the picker. After selection, explain each skipped
entry once, naming the tool once. Separate the retry command from the
surrounding text with a blank line on each side. Explicit selection and
terminal `--yes` report recovery in the affected tool's failure row. These
messages use the resolved config path when available. Blocked targets alone
cannot trigger CLI sign-in. Staged
install failures for disabled or unreadable entries include a retry command
for the affected ID with the original scope, profile, guidance and JSON
choices. The final counts do not repeat per-target errors.
Noninteractive `--project` instructions keep detection, installation and
verification scoped to the project.

Interactive setup exits nonzero when any selected setup fails. It retains
sign-in actions for successfully configured hosted targets even
when another tool fails. Selected already-configured hosted targets retain those
steps during a rerun or guidance-only failure; configuration status does not
prove OAuth readiness. Supported hosted targets can use the separately confirmed
sign-in flow; unresolved targets retain instructions. Failed checks use the
recovery guidance described above. A failed preflight leaves the existing
configuration untouched. Diagnostics never echo configuration contents.

Interactive next steps follow the selected tools. A configured but unselected
host receives no sign-in or tool-discovery instructions. When no tool selector
is needed, the no-op report covers the existing detected setup. Choosing a
guidance repair and then declining keeps that chosen host in the unchanged
report without configuration writes; hosted sign-in still requires both explicit
consent steps. Ordinary tool choices use names;
transport and replacement details belong in the review before confirmation.
Already-configured rows remain disabled when another tool needs setup or a
manual handoff. Use `githits init --detect-agents` to see hosted sign-in steps for
those existing connections.

The TypeScript prompt adapter distinguishes Ctrl-C from end of input for
Terms, setup, uninstall and sign-in choices. Native uninstall follows the
same cancellation contract. Ctrl-D and ordinary declines
keep status 0. Ctrl-C allows cancellation cleanup to finish before the CLI
terminates by SIGINT on POSIX or exits with status 130 on Windows. An
interrupted confirmation authorizes no writes. Optional hosted sign-in
happens after installation and leaves completed configuration intact.

The initial Exit choice shows `npx -y githits@latest init`. Distinguish CLI
skills from MCP in sign-in recovery. After a local session check, cancellation
describes only tool changes and omits further login instructions.

Native guided setup treats Escape and EOF as cancellation. After writes,
both hosts keep the setup status at 0 or 1 when interrupted during an
initial hosted check, a host command or its recheck. They print only the
remaining sign-in steps, excluding hosts already confirmed as signed in.
Ctrl-C at a GitHits prompt takes precedence over that status. After the
screen restores the cursor and input mode and the update notice finishes,
Unix init uses `signal_hook::low_level::emulate_default_handler(SIGINT)`.
The shell observes signal termination even when a previous foreground login
installed Tokio's handler. Windows returns 130. This rule is specific to
init prompts. Research keeps its own numeric exit status.

Interactive prompt rendering belongs to the prompt adapter. It wraps questions,
choice labels/descriptions, disabled reasons and confirmations at word boundaries,
reserving the selector prefix or confirmation suffix columns. Continued labels
retain indentation. Completed answers use concise labels on an indented line;
agent summaries use names without setup qualifiers. Disabled reasons stay on
the row when they fit. Choice values and defaults are unchanged.

Selector help fits a single line at 80 columns. Narrow terminals continue to wrap
between words. Project guidance help includes the committed-file warning on the
same help line.
