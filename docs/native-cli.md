# Moving to the native CLI

Keep using `npx githits@latest` on Apple silicon Macs and on Linux and Windows
(x64 or Arm64). On Intel Macs, 32-bit Windows and FreeBSD x64, pin the previous CLI
with `npm install -g githits@0.46.0` or use `npx -y githits@0.46.0`. In local
MCP configurations, replace `githits@latest` with `githits@0.46.0` too.

## Update commands and scripts

| Removed command | Use instead |
| --- | --- |
| `code files` | `githits list -R npm:express lib/ --silent` for paths only |
| `code read` | `githits read npm:express lib/application.js` |
| `code grep` | `githits grep -Fi Router npm:express --path-prefix lib/` |
| `docs list` | `githits list site:expressjs.com/en` for hosted pages or `githits list npm:express` for package files |
| `docs read` | `githits read https://expressjs.com/en/4x/api/` or pass a page ID |

`githits code diff` stays available. For an old repository page ID without a
ref, search again and read the returned target.

Put the grep pattern first. Use `-F` for literal text and `-i` to ignore case.
Package searches can include hosted docs even with a file filter. A successful
search with no matches now exits 0 instead of 1. Check the `hits` array in
`--json` output before acting on a match.

## Certificates and proxies

The CLI and local MCP server use the system trust store. If you used
`NODE_EXTRA_CA_CERTS`, install your organization's root certificate there.
On Linux you can instead set `SSL_CERT_FILE` or `SSL_CERT_DIR`. These replace
system discovery, so include all the roots you need.

Use HTTP or HTTPS proxy URLs. HTTPS requests try `HTTPS_PROXY`, then
`HTTP_PROXY`. Both HTTP and HTTPS now fall back to `ALL_PROXY`. Lowercase
settings take precedence. `NO_PROXY` also accepts CIDR ranges for IP addresses
such as `127.0.0.0/8`. See [network settings](implementation/config.md#native-proxy-settings).
