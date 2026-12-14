---
"githits": patch
"@githits/mcp": patch
---

- **Unsaved sign-ins** - When a refreshed sign-in cannot be saved, `settings terms accept --json` reports `token_refreshed: false` with the cause and sign-in guidance. Local MCP logs a `githits.auth` warning independently of keychain wait progress. On MCP 2026-07-28, clients must request logs to receive either notice as a log.
