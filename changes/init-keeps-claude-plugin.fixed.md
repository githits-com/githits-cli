---
"githits": patch
"@githits/mcp": none
---

- **Claude Code plugin kept during setup** - `githits init` no longer uninstalls the GitHits Claude Code plugin or its marketplace. When an enabled plugin already provides the hosted GitHits MCP server, init reports Claude Code as configured, adds no second server, and still installs requested skills and instructions. Sign in to the plugin's server from `/mcp` in Claude Code. `githits uninstall` leaves plugins in place.
