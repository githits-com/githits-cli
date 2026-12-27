---
"githits": patch
"@githits/mcp": none
---

- **Codex plugin timeouts** - If Codex takes too long to list plugins, `githits init` skips Codex and shows how to retry. This avoids adding a duplicate MCP connection while allowing other selected tools to finish setup.
