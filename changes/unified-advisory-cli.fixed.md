---
"githits": patch
"@githits/mcp": none
---

- **Resolve advisory IDs across publishers** - `githits vulns` text and JSON now use the canonical publisher outcome, including CVE-only and project-only evidence, attributed publication links and historical state. Independent OSV misses or ambiguous aliases no longer fail a resolved lookup; package failures still retain prior pages and exit nonzero.
