---
"githits": minor
"@githits/mcp": minor
---

- **`pkg_upgrade_review` accepts a `target`** - The MCP tool also takes one package as `target`: either unversioned (for example `npm:zod`) with `from` and `to`, as in `code_diff`, or a range such as `npm:zod@4.3.6..4.4.3`, as in `pkg_changelog`. Agents often used those forms and had their calls rejected. The existing fields and `packages[]` batches are unchanged; mixing forms returns an argument error.
