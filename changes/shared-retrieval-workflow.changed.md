---
"githits": patch
"@githits/mcp": patch
---

- **One retrieval workflow for MCP and CLI guidance** - `quick_start` and the
  `githits-mcp` skill now carry the same retrieval workflow as the
  `githits-code` skill, rendered with MCP tool names: name the missing fact,
  request selectors or line ranges directly, batch independent lookups, and
  fix rejected arguments before reading results. The CLI skill is unchanged.
