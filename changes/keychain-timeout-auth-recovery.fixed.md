---
"githits": patch
"@githits/mcp": patch
---

- **Keychain timeout recovery** - File-mode logout completes when a read from the inactive keychain times out and local files are removed. Proactive refresh can keep using a valid token from the current session when credentials are temporarily unavailable, and excludes tokens rejected by OAuth.
- **Package advisory guidance** - Scheduled retries include the UTC date. Zig package overviews retain advisory counts and omit the unsupported report action. The native vulnerability report follows cursors across empty advisory pages.
