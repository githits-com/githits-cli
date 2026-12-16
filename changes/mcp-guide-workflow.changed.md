---
"githits": patch
"@githits/mcp": patch
---

- **Benchmark workflow in the MCP guide** - `quick_start` and the
  `githits-mcp` skill now say to look things up to make a change when
  implementing, draft early and let errors choose further lookups, read public
  signatures before implementation source, and stop after two lookups that
  change nothing. They route unknown declarations to symbol search, recover
  from empty results with symbol search or `list`, and keep `research` and
  `get_example` for questions, cross-file behavior and cross-project usage.
  `search` and `grep` descriptions use the same routing.
