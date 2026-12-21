---
"githits": patch
"@githits/mcp": none
---

- **Pinned Pi adapter** - `githits init` installs the Pi MCP adapter at a tested version (`npm:pi-mcp-adapter@7.0.1`) instead of the latest release. `githits uninstall` still removes any installed version. Pi's `pi update` skips pinned packages; GitHits releases update the pin.
