---
"githits": patch
"@githits/mcp": patch
---

- **Source reports no longer all labelled OSV** - With `--details` (MCP `details: true`), vulnerability reports now head the source section "Current advisory reports", and a missing record reads "Current source record unavailable". The option's help and tool description no longer say the metadata comes from OSV. Source records can also come from the CVE List, so the OSV label was wrong for some entries.
