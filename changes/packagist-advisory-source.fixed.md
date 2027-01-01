---
"githits": patch
"@githits/mcp": patch
---

- **Packagist advisories have a readable source name** - When a report cites a security advisory from Packagist, the PHP package registry, its text names the source `Packagist`, not the raw code `PACKAGIST`. This applies to vulnerability reports and upgrade reviews in the CLI and MCP tools. JSON output keeps the code `PACKAGIST`.
