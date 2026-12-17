---
"githits": none
"@githits/mcp": none
---

- **Request timeouts** - Native JSON errors now report the client timeout in milliseconds when example generation, lookups or account settings reach their local deadline. A rate limit keeps its retry delay even if its response body is interrupted. An example that may have been saved remains unsafe to retry automatically.
