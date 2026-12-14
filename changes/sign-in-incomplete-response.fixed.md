---
"githits": patch
"@githits/mcp": patch
---

- **Sign-in diagnostics** - If GitHits returns an incomplete sign-in response, the CLI now explains when to contact support. An invalid `GITHITS_ENV` tells you how to fix the setting without suggesting another login.
- **CLI and MCP refresh errors** - A malformed sign-in response after a rejected token now returns `PROTOCOL_ERROR` instead of `UNKNOWN`, with support guidance in `details.action`.
