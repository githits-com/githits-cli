---
"githits": patch
"@githits/mcp": patch
---

- **Source reports no longer all labelled OSV** - With `--details` (MCP `details: true`), the source section of a vulnerability report is now headed "Current advisory reports". Each record's schema line reads "Source schema", and a missing record reads "Current source record unavailable". The option's help, the MCP tool descriptions and the package skill no longer say the reports come from OSV. Source records can also come from the CVE List, so the OSV label was wrong for some entries.
