---
"githits": patch
"@githits/mcp": none
---

- **Doctor redacts credential-bearing input** - Text and JSON diagnostics omit credentials in service URL overrides, file contents quoted by parse errors, and unexpected auth metadata fields. Invalid service URL overrides are identified by their environment variable names.
