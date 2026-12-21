---
"githits": patch
"@githits/mcp": none
---

- **Claude Code plugin kept during setup** - `githits init` and `githits uninstall` no longer remove the GitHits Claude Code plugin or its marketplace. For user-level setup, unless `--local` is given, an enabled plugin that already provides the hosted GitHits MCP server marks Claude Code as configured: init adds no second server and still installs requested skills and instructions. Sign in to the plugin's server from `/mcp` in Claude Code.
