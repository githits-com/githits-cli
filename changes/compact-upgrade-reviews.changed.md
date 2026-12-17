---
"githits": minor
"@githits/mcp": minor
---

- **BREAKING: compact upgrade reviews** - CLI and MCP now summarize text and JSON by default. Single reviews preview up to two prioritized changes instead of five. For all matching statements and full JSON evidence, use `githits pkg upgrade-review --verbose --json` or call `pkg_upgrade_review` with `format: "json", verbose: true`.
