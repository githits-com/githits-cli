---
"githits": patch
"@githits/mcp": patch
---

- **CLI and MCP refresh errors** - A malformed sign-in response after a rejected token now returns `PROTOCOL_ERROR` instead of `UNKNOWN`, with support guidance in `details.action`.
