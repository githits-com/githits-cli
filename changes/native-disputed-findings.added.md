---
"githits": none
"@githits/mcp": none
---

- **Why sources disagree about a vulnerability** - `pkg vulns` and `pkg_vulns` say which sources conflict over an advisory, which one GitHits follows and why, and which linked changes still need a check. Reports count the excluded advisories that a source still lists as affecting the package. `--scope disputed` (`advisory_scope="disputed"` in MCP) lists them.
