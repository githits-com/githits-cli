# Moving to the native CLI

Use Arm64 Node on Apple silicon and 64-bit Node on 64-bit Windows.
On Intel Macs and 32-bit Windows, run `npx -y githits@0.47.0`.
For a global install, use `npm i -g githits@0.47.0` and set
`GITHITS_DISABLE_UPDATE_CHECK=1` to hide prompts to install `@latest`.
FreeBSD, 32-bit ARM Linux and RISC-V Linux also lack a native build.

**Local MCP on an older platform** — After each `init`, replace `githits@latest`
with `githits@0.47.0` in your AI tool's MCP settings. Even the pinned installer
writes `@latest` for local servers.

| Removed | Replacement |
| --- | --- |
| `code files` | `githits list -R npm:express lib/ --silent` |
| `code read` | `githits read npm:express lib/application.js` |
| `code grep` | `githits grep -Fi Router npm:express --path-prefix lib/` |
| `docs list` | `githits list site:expressjs.com/en` for hosted pages or `githits list npm:express` for package files |
| `docs read` | `githits read https://expressjs.com/en/4x/api/` or pass a page ID |

For old repository page IDs without a ref, search again and read the returned target.

**Scripts** — `code diff` stays. `list --silent` prints one page of paths.
For all pages, use `--json` and pass each `nextCursor` to `--after` until empty.
Grep takes the pattern first. Use `-Fi` for case-insensitive literal matching.
Package results can include hosted docs. An empty search now exits 0 instead of 1.
Check the `hits` array in `--json` output.

**Network** — Move certificates from `NODE_EXTRA_CA_CERTS` to the system trust
store or use [Linux CA settings](implementation/config.md#native-tls-trust).
HTTPS uses `HTTPS_PROXY`, then `HTTP_PROXY`. Both protocols now fall back to
`ALL_PROXY`. Lowercase settings win. `NO_PROXY` accepts CIDR ranges for IP addresses.
