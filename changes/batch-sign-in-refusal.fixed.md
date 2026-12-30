---
"githits": patch
"@githits/mcp": patch
---

- **Checks of several packages report a refused sign-in** - When your sign-in expires while `githits pkg vulns` or MCP `pkg_vulns` checks several packages, and the renewed sign-in is refused too, the check now always fails with the same sign-in error as a check of one package. Previously, if this happened while a long advisory list was still loading, the text report said `Some details could not be loaded` and suggested trying again. Other loading problems still leave the rest of the report in place.
