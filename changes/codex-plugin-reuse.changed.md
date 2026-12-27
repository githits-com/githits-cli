---
"githits": patch
"@githits/mcp": none
---

- **Codex plugin detection** - User-level `githits init` now reuses the official GitHits plugin when Codex reports it installed and enabled, avoiding a duplicate MCP entry. Existing direct settings, project setup and explicit `--local` keep their usual behavior.
