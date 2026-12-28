---
"githits": patch
"@githits/mcp": patch
---

- **More advisory details in batch vulnerability checks** - With several targets, `githits pkg vulns` and MCP `pkg_vulns` text now shows for each target the version ranges that matched the package's own advisories, where a single-package report shows them, and a `Related vulnerabilities` section with the title, severity, ranges and fixes of advisories not proven to apply to the package, including the vcpkg port version whose source has a verified fix. It also shows which upstream releases fix the bundled advisories, for example `Upstream: 3 fixed in 1.22.3, 5 in 1.22.4, 5 unknown`. With `--verbose` (MCP `verbose=true`), each bundled advisory has its severity and title instead of standing in a list of IDs. Until now such related advisories appeared only as `1 undecided advisory`. Bundled and related advisories in a batch do not link their sources; `githits vulns <ID>` or a single-package report with `--verbose` does. JSON output is unchanged.
