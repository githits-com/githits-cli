---
"githits": patch
"@githits/mcp": none
---

- **Consistent keychain sign-in reads** - Local CLI and MCP credential reads now wait for a concurrent refresh or logout, so they read a complete set of Windows credential chunks and avoid stale session metadata. Read-only keychain access still works on macOS and Linux when a sandbox denies the lock.
