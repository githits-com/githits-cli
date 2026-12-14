---
"githits": none
"@githits/mcp": none
---

- **Native sign-in errors** - The native CLI and MCP server now return `NETWORK` instead of `TIMEOUT` for connection failures during refresh after a rejected sign-in. Local sign-in deadlines include `details.timeoutMs`. An HTTP 504 reports `TIMEOUT` without a local duration.
