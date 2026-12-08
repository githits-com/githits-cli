---
"githits": minor
"@githits/mcp": minor
---

- **Breaking grep and list wait limit** - The CLI `--wait` and MCP `wait_timeout_ms` accept up to 210000 ms. Update calls that previously requested a longer wait.
