# Troubleshooting GitHits setup

## Configured, but GitHits tools are missing

Open a new agent session so it loads the MCP configuration and any installed
skills. In your agent's MCP settings, check that GitHits is enabled and complete
its sign-in prompt. A successful configuration write does not prove that the
agent has signed in or loaded the tools.

To inspect the detected connections without changing configuration:

```sh
npx githits@latest init --detect-agents
```

For project-level setup, add `--project`. This reports configuration status;
it does not test an authenticated MCP tool call.

## Changing an existing connection

Use `npx githits@latest init` and choose the existing user or project scope.
Review the changes before replacing a connection. Project files may be committed.
Use `--no-guidance` for MCP alone.

The manual examples in `githits mcp` are for new connections. Keep unrelated
servers and check for an existing GitHits entry before adding another, even
if the name differs only in capitalization.

## Grok Build (Cursor)

The `cursor` setup target writes `~/.cursor/mcp.json` for the user or
`.cursor/mcp.json` in a project. Sign in where you use GitHits.

- On **desktop**, open **Customize > MCPs**, select **GitHits**, and follow the sign-in prompts.
- In the **terminal UI**, run `grok inspect` in your shell to check the source.
  If GitHits comes from `.cursor/mcp.json`, open `/mcps`, select **GitHits**,
  and press `i` to sign in.
  The [TUI](https://docs.grok.com/build/features/mcp-servers) gives its own
  `config.toml` files priority and can disable Cursor compatibility.
  GitHits setup and removal leave those files alone.
- For the **legacy Cursor CLI**, run the following commands in your project.

```sh
agent mcp login GitHits
agent mcp list
agent mcp list-tools GitHits
```

For a TUI-only setup, check `grok inspect` first. If GitHits is absent,
run `grok mcp add --transport http GitHits https://mcp.githits.com`.
Use `grok mcp remove GitHits` to remove that native user entry.

Open a new chat and check that GitHits tools are available. The GitHits CLI
and Grok Build have separate sign-ins.

## Other remote MCP connections

Interactive init can offer to run supported native sign-in commands after
checking their status. It shows each command and asks before running it. Run
`npx githits@latest init` again to finish a previously skipped sign-in. Declining
keeps the commands below; `--skip-login` and `--yes` also leave sign-in manual.

If the Codex plugin check times out, setup skips Codex to avoid creating
a duplicate connection. From your home folder, run
`codex plugin list --marketplace openai-curated-remote` with the same Codex
profile. Wait for the list to load, then retry setup. If it keeps timing out,
you can connect the GitHits plugin in ChatGPT and verify it in Codex.

If setup reports that the GitHits plugin is enabled in Codex CLI, open the
[GitHits plugin in ChatGPT](https://chatgpt.com/plugins/plugin_asdk_app_6ae059be511481918e3573fb5885dbb8)
and choose **Connect** if prompted. For direct MCP setup, use the sign-in
action in the selected agent.

- Codex CLI uses `codex mcp login githits`.
- Antigravity CLI users can open `/mcp` in `agy` and sign in to GitHits.
- Recent Claude Code uses `claude mcp login githits`. Older versions and
  project-level connections use `/mcp`.
- Gemini CLI uses `/mcp auth githits`.
- Pi uses `/mcp-auth GitHits` with `pi-mcp-adapter`, or `pi mcp login GitHits`
  with its built-in MCP support.
- OpenCode uses `opencode mcp auth GitHits`, and Kilo Code uses `kilo mcp auth GitHits`.
- Other supported editors expose GitHits authentication in their MCP settings.

Codex saves sign-in under the server name. If setup changes `GitHits` to
`githits`, the earlier sign-in stays under the old name. Sign in again with
`codex mcp login githits`.

After sign-in, open a new agent session and check that GitHits tools are
available. If sign-in was skipped during setup, you can complete it in the
agent without reinstalling GitHits. A failed status check means sign-in could
not be checked; it does not prove you are signed out.

Cancelling a sign-in leaves the installed configuration in place. Init prints
instructions for unresolved connections. Some hosts handle Ctrl-C as an ordinary
failure; use Ctrl-C again at the next selector to stop. On Windows, a native
`.cmd` wrapper may ask **Terminate batch job (Y/N)?**.

Claude Desktop connects through the
[GitHits directory page](https://claude.ai/directory/githits). Connect and sign
in there; rerunning CLI setup cannot activate that account-level connector.

## Local MCP or direct CLI authentication

The manual Claude Code and VS Code examples require `npx` on the server's
PATH. Sign in where the MCP server runs, including in remote workspaces.
Local integrations use the GitHits CLI's authentication, separate from remote
agents' OAuth sessions:

```sh
npx githits@latest auth status
npx githits@latest login
```

For runtime and connectivity diagnostics:

```sh
npx githits@latest doctor
```

See the [authentication documentation](https://docs.githits.com/authentication)
for keychain, file-storage and CI configuration.

## Signing in over SSH

If the MCP server runs remotely and the browser runs locally, follow the
[SSH forwarding instructions](README.md#authentication). Forward the callback
port from the browser machine and run `npx githits@latest login --no-browser --port 8765`
on the server if you used the example port 8765.

## Setup reports a configuration error

Inspect the file named by the error. Check permissions, file syntax and the
GitHits MCP entry before rerunning setup for that tool. Init leaves malformed,
unreadable or disabled entries unchanged rather than replacing them silently.

If one tool fails while another succeeds, fix only the failed tool. Completed
connections retain their sign-in steps and do not need reinstalling.
