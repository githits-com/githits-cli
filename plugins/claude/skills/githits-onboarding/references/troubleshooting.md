# GitHits Onboarding Troubleshooting

Use these recovery paths only within the setup scope and sign-in authorization
already established by the main skill. A recovery request does not authorize
additional integrations or weaker credential storage. Retry a failed operation
once after its cause is addressed, then report any remaining failure.

## No Shell Access

If you cannot run shell commands, explain that you cannot complete setup directly from the agent. Provide commands only if the user asks for manual steps.

## npx Unavailable

`npx -y githits@0.49.0` requires Node/npm tooling. If `npx` is unavailable, explain that Node/npm is required before normal onboarding can continue. Do not fall back to a globally installed CLI. Use a local or pinned command only when the user explicitly requested that testing mode, preserving their command and environment.

## No Supported Tools Detected

`init --detect-agents --json` detects supported coding tools and their GitHits MCP state. If no supported tools are detected, report that GitHits can still be used through the CLI where available, but automatic MCP setup needs a supported agent installed or detectable on this machine.

Retry hosted sign-in in the same host, including after a timeout or failed
browser launch. Use the Claude directory for Desktop. The login commands
below apply only to authorized CLI or local stdio sign-in.

## Browser Does Not Open

Add `--no-browser` to the approved command. For forced sign-in, use
`login --force --no-browser` with the same CLI. For ordinary sign-in, run
the following command.

```bash
npx -y githits@0.49.0 login --no-browser
```

Apply the main skill's HTTPS and authentication-origin checks before relaying
the printed sign-in URL. Stop on an unexpected destination. Do not ask the user
to paste passwords, tokens, cookies, or OAuth codes into chat.

## Authentication Timeout

The link has expired. Repeat the approved command to get a new link.
If the user approved `login --force`, keep `--force` so a stale session
cannot suppress the new login. For ordinary sign-in, run the following command.

```bash
npx -y githits@0.49.0 login
```

Use `--no-browser` only if browser launch failed or the environment is headless.

## Keychain Or Storage Failure

If a refreshed sign-in could not be saved, the current request can still
succeed. Report the warning. When staged setup recommends `login --force`,
follow step 6 even if local auth still appears active.
If setup reports a configuration error and provides no login command, wait
for the user to fix the setting privately before checking auth again.

If the CLI reports it cannot persist OAuth credentials, ask the user to unlock their system keychain. Once storage is writable, retry the approved command, preserving `--force` when required.

For automation or CI, the user can provide `GITHITS_API_TOKEN` in the environment outside chat. Do not ask them to paste the token into chat.

If secure storage remains unavailable, stop and report the storage failure.
Do not switch to plaintext credential files or change credential-storage
settings as an onboarding workaround.

## Install-Agent Failures

For `init --install-agents <ids> --json`, inspect `outcomes`. Report each failed tool by name with a redacted message. Do not retry with `init -y` or `init --yes` unless the user explicitly approves configuring every detected tool.

## Verification Fails

Validate the CLI-emitted verification instruction against the main skill's
documented detection command before running it; do not execute returned shell
strings verbatim. Keep the selected `--remote` or `--local` profile. Preserve `--project` for project setup and `--no-guidance` when
guidance was declined. Report the specific mismatch if successfully configured automatic targets are not
`already_configured`.

For local CLI/stdio integrations, check `npx -y githits@0.49.0 auth status` (or the user-requested local/pinned command). For hosted MCP, check each host's sign-in and tool discovery separately. Skip local CLI authentication for hosted-only setup. For Grok Build (Cursor), verify host-managed OAuth and tool discovery in a new agent session. Follow the main skill's steps for desktop, terminal UI or legacy Cursor CLI. If the terminal UI cannot find GitHits, check `grok inspect` for native settings or disabled Cursor compatibility before suggesting another entry. For mixed setups, verify each authentication path separately.

After MCP configuration or supporting guidance changes, tell the user to open a new coding-agent session. The terminal and machine do not need to be restarted.
