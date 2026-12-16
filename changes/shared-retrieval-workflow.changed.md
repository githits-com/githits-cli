---
"githits": patch
"@githits/mcp": patch
---

- **One retrieval workflow for MCP and CLI guidance** - `quick_start`, the
  `githits-mcp` skill and the `githits-code` skill now carry the same
  retrieval workflow, rendered with each surface's tool names. The MCP guide
  gains the fuller rules already in the CLI skill: name the missing fact,
  request selectors or line ranges directly, batch independent lookups, and
  fix rejected arguments before reading results. Both surfaces now route
  deliverable questions to start with `research` right after the
  implementation purpose line.
