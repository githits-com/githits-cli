---
"githits": patch
"@githits/mcp": patch
---

- **Sign-in failures in package tools** - Sign-in deadlines and connection failures now report retryable `TIMEOUT` and `NETWORK` errors instead of `UNKNOWN`. Local deadlines include `details.timeoutMs`.
