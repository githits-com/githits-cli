---
"githits": patch
"@githits/mcp": patch
---

- **Batch vulnerability checks give the same advisory details as single ones** - With several targets, `githits pkg vulns` and MCP `pkg_vulns` text now shows what a single-package report shows for each of them: the version range that matched each of the package's own advisories, a `Related vulnerabilities` section with the title, severity, ranges and fixes of advisories not proven to apply to the package, and which upstream releases fix the bundled advisories, for example `Upstream: 3 fixed in 1.22.3, 5 in 1.22.4, 5 unknown`. With `--verbose` (MCP `verbose=true`), each bundled advisory has its severity and title instead of standing in a list of IDs. Until now such related advisories appeared only as `1 undecided advisory`. JSON output is unchanged.
