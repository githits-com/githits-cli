---
"githits": patch
"@githits/mcp": patch
---

- **Vulnerability details** - Reports with many bundled findings load faster with `--verbose` (MCP `verbose: true`) and with `--details --json`. In advisory and vulnerability text, a link now stays on the same line as its label, even when it is wider than the terminal. `githits vulns <ID> --verbose` also shows the affected range of Packagist advisories under Details instead of "unknown", and its JSON includes that range as `vulnerableVersionRange`.
