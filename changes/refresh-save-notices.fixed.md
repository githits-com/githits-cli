---
"githits": patch
"@githits/mcp": patch
---

- **Unsaved sign-ins** - When a refreshed sign-in cannot be saved, `settings terms accept --json` reports `token_refreshed: false` with sign-in guidance. Local MCP sends a warning even if the request already showed a keychain wait.
