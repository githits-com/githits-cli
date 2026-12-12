---
"githits": patch
"@githits/mcp": patch
---

- **Keychain read deadline** - Both local clients share concurrent reads of the same credential, show a delayed keychain waiting notice, and report a timeout with recovery guidance. MCP sends the notice as progress or a protocol log and preserves the `KEYCHAIN_TIMEOUT` error code.
