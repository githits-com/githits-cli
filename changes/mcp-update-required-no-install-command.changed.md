---
"githits": patch
"@githits/mcp": patch
---

- **No install command in MCP update errors** - `UPDATE_REQUIRED` errors from MCP tools no longer include `npm i -g githits@latest`, which does not apply to a hosted server. The CLI still shows its update command.
