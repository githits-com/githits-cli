---
"githits": patch
"@githits/mcp": none
---

- **Preserve sessions through OAuth callback and exchange failures** - A failed callback or transient OAuth exchange failure during `githits login --force` preserves the stored client registration. Rejected-client cleanup preserves a newer session saved by another sign-in.
