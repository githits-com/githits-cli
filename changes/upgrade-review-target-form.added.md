---
"githits": minor
"@githits/mcp": minor
---

- **`pkg_upgrade_review` accepts `target`, `from` and `to`** - The MCP tool also takes one package as an unversioned `target` (for example `npm:zod`) with `from` and `to` versions, the same arguments `code_diff` uses. Agents often used that form and had their calls rejected. The existing fields and `packages[]` batches are unchanged; mixing forms or putting a version in `target` returns an argument error.
