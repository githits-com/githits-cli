# Native setup and removal

The `githits` binary owns setup because it controls terminal input, local
paths, subprocesses and login. Start with the [shared selection rules](init-guidance-and-expanded-agent-support.md#setup-and-selection)
for product behavior and the [output contract](init-setup-output.md) for
what users see. The [workspace guide](rust-workspace.md#native-setup-status)
describes the classifiers and transactions. The modules below live under
[`crates/githits/src/init`](../../crates/githits/src/init).

## From detection to execution

1. `command.rs` validates the mode before discovery. Detection and staged
   installation are mutually exclusive. Only these modes accept `--json`
   and neither accepts `--yes`. Plain redirected setup gives staged
   instructions. With either input or output redirected, `--yes` fails
   before scanning.
2. Resolve the [shared host data](init-guidance-and-expanded-agent-support.md#host-definitions)
   at runtime. Keep executable lookup, overrides and platform path handling
   out of generated assets. Retain the discovered Pi and Amazon Q commands.
   Availability is independent of MCP readiness so direct CLI skills can
   select agents without probing their servers.
3. `status.rs` retains each host's availability, effective profile, check
   and failure source. Keep the resolved route through review, execution,
   verification and reporting. Follow the [transport rules](init-guidance-and-expanded-agent-support.md#mcp-transport-and-authentication)
   even when only an adapter or server name needs repair. Detection reads
   guidance and historical locations without enrolling a skill.
4. `executor.rs` uses one ordered plan for preview, execution and change
   rows. A precondition check can invalidate the plan. Stop that sequence
   on failure and return completed steps and typed errors to the caller.
   Do not roll back earlier changes or repeat a probe to explain an error.

## Editing a selected route

| Route | Implementation boundary |
| --- | --- |
| File | `config/file.rs` owns preflight, comparison with the intended document, atomic replacement and persisted verification. Follow the [UTF-8, symlink, permission and removal rules](rust-workspace.md#native-setup-file-changes). Atomicity covers one file and does not serialize writers. |
| JSON and JSONC | `config/json.rs` uses property and punctuation spans for [key and separator edits](init-guidance-and-expanded-agent-support.md#json-and-jsonc-configuration-edits). Count source members before a parsed object can collapse duplicate names. |
| Codex TOML | `config/toml_edit.rs` distinguishes quoted and dotted paths, descendant tables and inline members. Preserve neighboring comments and newline style. |
| Hermes YAML | `config/yaml_edit.rs` reads comments and separators between event spans. Check [block and flow edits](init-guidance-and-expanded-agent-support.md#hermes-yaml-configuration-edits), including implicit nulls and explicit keys. Reject a change that alters unrelated aliases. |
| Command | Use the scanned executable and scope, preserve Windows shim quoting and apply probe deadlines only to checks. Follow the [cleanup and key repair order](rust-workspace.md#native-setup-status). A failed command scan blocks command removal too. |
| Pi composite | Keep adapter checks separate from file classification. Follow the [scope and verification rules](init-guidance-and-expanded-agent-support.md#mcp-transport-and-authentication). A rerun after partial setup must repair only the outstanding step. |

Use parser ranges for existing nonblank documents. Never serialize the
whole document to repair a single entry. Distinguish invalid syntax from
read failure and follow the [diagnostic policy](init-guidance-and-expanded-agent-support.md#configuration-diagnostics).

## Staged installation

`install.rs` trims comma-separated IDs, drops empty fields and deduplicates
in first-request order. Reject the entire request before writes for an
empty selection, unknown IDs, unsupported project targets or undetected
agents, in that order. Include the missing link target if a dangling
directory hid a requested agent.

Run automatic targets in request order and append manual handoffs. Unless
guidance was disabled, apply one guidance plan using the scanned profiles.
Include already configured and failed automatic targets, excluding conflicts
and Codex plugin inventory timeouts.
Render text and JSON from the same outcomes. Apply the [staged status rules](init-setup-output.md#structured-and-human-output)
after execution. Even with `--skip-login`, a usable local change can require
a saved-session check. Only auth may refresh the session. Never launch login.
Print the setup result before surfacing a keychain read timeout.

## Terminal setup

`terminal.rs` separates selected MCP changes, guidance targets and unchanged
agents. For guided setup and `--yes`, show scope, transport and replacements before login
or writes. A manual handoff counts as a selection. Report the full unchanged
set only when there is nothing to select. Reuse the executors directly.
Calling the staged command would reverse the order of sign-in and writes.

Guided setup gates questions with `terminal::can_prompt()`. Redirected
streams and unsupported Windows consoles get noninteractive instructions.
Choose the route before detection. Offer hosted MCP by default, local-first,
CLI skills or exit. Default to user scope, respect profile, project and
guidance flags and explain project files before review. Reject CLI skills
with `--no-guidance` before probing.

Use one catalog-ordered scan for MCP selection, review and installation.
Hide unavailable tools and disable unsupported or complete rows. Preselect
manual targets and missing guidance. Leave blocked rows selectable but
unchecked with their reason, omitting staged retry advice. Recompute
guidance and verification after opt-outs. Show the directory action only
when selected. Distinguish no tools, manual-only results, empty selection,
decline and cancellation. Skip write confirmation for verification alone.

Guided setup shares review, local session checks, execution, late conflict
checks, verification, summary and next steps with `--yes`. Only guided
setup asks for write and sign-in consent. After consent use the same
browser flow as [automatic sign-in](auth.md#interactive-automatic-sign-in).
Resolve retry, continue or cancel before writes. Keep specific recovery
advice once, including keychain failures during login's storage recheck.

For direct CLI skills, filter by availability and in-scope skill folders
without MCP probes. Review every planned file before confirming changes.
Offer local sign-in even on reruns. Install and verify the code and package
skills and references through the guidance editor, preserving MCP files
and unrelated skills. Confirm installation and sign-in without claiming
service readiness. Leave a blank line before the login command, indent it
two spaces beyond the warning row and separate the reload reminder with
a blank line.

For actionable local changes, `auth/setup.rs` owns the [sign-in decision](rust-workspace.md#native-setup-file-changes).
Preserve the stage of a failure so a preflight read timeout can stop writes
while a failed final save can leave setup usable. Honor browser and port
choices. Skipped and entirely hosted setup bypass local sign-in.

`host_auth.rs` takes injected consent for [guided hosted sign-in](init-setup-output.md#guided-hosted-sign-in).
Await the chooser after the summary only for guided MCP setup without
`--skip-login`. Require overall consent and confirmation of each exact
command. Keep staged, redirected, detection and `--yes` paths free of
hosted probes and login commands. On Unix the recheck uses `signal-hook`
without default features to distinguish a new SIGINT from a delayed
notification of an earlier interrupt.
Deduplicate selected usable hosted agents in display order. Probe capabilities
for up to five seconds and status for up to ten. Named authentication requires
both listing and named login support. Accept only one matching server with
the expected endpoint and scope. Release the temporary user directory from
recursive cleanup before running commands and remove it only if empty.
Keep project commands in the project. Restore terminal modes without closing
borrowed Windows stdin. A consumed interrupt must not cancel the next prompt.

## Shared terminal prompts

Follow the [workspace prompt contract](rust-workspace.md#native-setup-file-changes)
for console eligibility, pending input, disabled rows, Ctrl-C handling,
no-answer results and terminal handoff. If input is ineligible, use the
non-interactive route. Cancellation never authorizes a change. Exit normally
on no answer and propagate unexpected I/O failures.

Before hiding the cursor, disable ISIG, ICANON and ECHO on Unix or
ENABLE_PROCESSED_INPUT on Windows. Preserve output flags and keep SIGINT
unmasked. Keep Ctrl-C in key mode between reads and during redraws.
Restore the cursor before restoring input mode on every return.

The caller owns cancellation messages and status. Escape and EOF before
writes leave tools unchanged and exit successfully. After writes, Escape,
EOF and interrupts during hosted checks, commands or rechecks retain the
setup result (0 or 1), completed writes and outstanding instructions.
Ctrl-C at a GitHits prompt overrides that result. After cleanup and the
update notice, Unix init calls `emulate_default_handler(SIGINT)` even if
a foreground login installed Tokio's handler. Windows returns 130.
Research keeps its own interrupt policy.

Offer at least one selectable row. Show disabled reasons. Arrow keys and
`j`/`k` wrap through enabled rows. In multi-select, Space toggles a row,
`a` selects all or none and `i` inverts enabled rows. Return checked indices
in input order. For confirmation, show the default and let Enter accept
it. Parse the whole answer in the shared control and reprompt on invalid input.

Wrap to display columns and scroll long lists with a visible range. Use
ASCII markers and plain text when the caller disables color, `NO_COLOR`
is set or stdout lacks color support. Clear the active frame and restore
the cursor on exit. Indent a completed answer two spaces beyond its question.

## Guidance and uninstall

`guidance/mutation.rs` deduplicates by destination in first-request order.
Preflight missing destinations for a skill before its first write. Apply
skills before instructions. Stop installation on failure, verify active
targets before historical cleanup and continue independent cleanup after
an error. Direct CLI skills write the CLI block, which keeps any other
block, and skip historical cleanup. Keep explicit
repair separate from [automatic maintenance](init-guidance-and-expanded-agent-support.md#installed-mcp-skill-lifecycle).

Use `guidance/block.rs` for the same [marker choice](init-guidance-and-expanded-agent-support.md#supporting-mcp-guidance)
on read, write and removal. Ignore the BOM when checking for empty content
and the VS Code user header. Use LF in new files and retain the existing
line ending on replacement. Removal cannot infer a missing final newline.
Use `guidance/links.rs` for named, intermediate and resolved paths during
detection, migration and removal. A linked references directory can lose an
owned reference without losing the link or unrelated files.

`command.rs` forwards inherited `--project` and `--yes` to the
[shared removal coordinator](rust-workspace.md#uninstall) for `uninstall`
and `init uninstall`. Without `--yes`, prompt terminal users for scope
unless `--project` fixes it. Collect individual tool selections for user
removal or one default-no confirmation for project cleanup. Reject partial
selection of a shared config entry before writes. Redirected user
removal without confirmation prints instructions and succeeds without writes.
Redirected `--project` without `--yes` inspects the project and requests
confirmation if anything needs removal. Confirmed cleanup includes the old
`.githits/init/project-setup.json` marker. User removal inspects
stale Pi files even without Pi. Separate scope-wide consent from a subset
of tools and [protect guidance](init-guidance-and-expanded-agent-support.md#uninstall-and-reporting)
for retained and failed targets. Honor `--keep-guidance` independently of
MCP cleanup.

## Parity checks

Use the [local comparison commands](rust-workspace.md#local-checks) with
the built TypeScript CLI from the native change's base and the release
binary. Use separate identical homes and project trees, allowlisted
environment variables, isolated config paths, stub-only agent lookup and
fake login dependencies. Never use live credentials or sign-in.

- Compare every catalog route in both profiles and supported scopes. Include
  unsupported scopes, preserve mode, explicit migration, disabled and
  malformed entries, failed checks, partial writes, repair and reruns.
  Check both orders for shared Claude Code and Pi project files.
- Compare stdout, stderr, status, parsed JSON, per-host command order and
  before/after trees including bytes and link targets. Independent discovery
  probes may run concurrently. Normalize temporary paths and terminal
  control noise only. Include compact files, comments, BOM, CRLF, trailing
  separators, last removal, permissions, dangling links and private parser
  inputs. Compare safe locations without exposing values.
- Use Unix pseudo-terminals on macOS and Linux for mixed streams, prompts
  and narrow no-color output. Check copyable commands and redirected
  results. Include Windows paths, shims, junctions and atomic replacement
  on Windows. Replay the same cases through the binary when a command
  exposes a previously internal operation.
- Compare guided choices, defaults and answers by meaning across renderers.
  Exercise both scopes, profile overrides, opt-outs, direct skills, login
  instructions, recovery and cancellation at each boundary. Repeat mixed
  streams and `--yes`. Check both removal spellings, `init --yes uninstall`,
  inherited `--project`, unknown actions, refusal, cancellation, CLI-only
  installs, shared guidance, failed removals, bulk cleanup and `--keep-guidance`.
- Interrupt between key reads in an isolated PTY. Verify shell status 130
  and `WIFSIGNALED` before and after login and at both hosted questions
  after successful and failed setup. Check ConPTY status and mode restoration
  without forcing input mode, including whether echoed keys need clearing.
