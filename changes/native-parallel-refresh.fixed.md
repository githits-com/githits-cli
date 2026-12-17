---
"githits": none
"@githits/mcp": none
---

- **Sign-in during parallel lookups** - Concurrent requests share one sign-in refresh, even if the service asks them to wait or the replacement cannot be saved. If a package lookup fails or you press Ctrl-C during refresh, GitHits finishes saving your sign-in before exiting.
