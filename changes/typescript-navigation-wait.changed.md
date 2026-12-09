---
"githits": minor
"@githits/mcp": minor
---

- **Longer indexing waits** - The TypeScript CLI and MCP accept up to 210000 ms for read, search, and search status. The legacy CLI code read, files, and grep commands also accept 210000 ms. Defaults remain at 30000 ms.
