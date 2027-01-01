---
"githits": patch
"@githits/mcp": patch
---

- **Advisory text no longer shows the schema version** - The full advisory texts of `githits pkg vulns --details`, MCP `pkg_vulns` with `details: true` and `githits vulns <ID> --verbose` no longer print `Source schema` or `OSV schema`. JSON output keeps `schemaVersion`.
