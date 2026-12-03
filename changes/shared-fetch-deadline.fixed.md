---
"githits": patch
"@githits/mcp": patch
---

- **Release completed HTTP deadlines** - GitHits service requests clear their deadline when response consumption finishes, freeing request context promptly while retaining cancellation and timeout handling for stalled reads.
