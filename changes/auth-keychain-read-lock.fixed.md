---
"githits": patch
"@githits/mcp": none
---

- **Consistent keychain sign-in reads** - Local CLI and MCP credential reads now wait for a concurrent refresh or logout, preserving the Windows credential chunks and session metadata.
