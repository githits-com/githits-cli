---
"githits": patch
"@githits/mcp": none
---

- **Pi setup and uninstall** - `githits init` uses the MCP support built into Pi 0.99 and later when `pi-mcp-adapter` is not installed. Older versions and existing adapter setups work as before. `githits uninstall` now removes only the GitHits entry and leaves `pi-mcp-adapter` installed, since other MCP servers may use it.
