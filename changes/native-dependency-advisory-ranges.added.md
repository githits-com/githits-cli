---
"githits": none
"@githits/mcp": none
---

- **Why a dependency advisory does not apply** - Native `pkg vulns --transitive` and `pkg_vulns` with `include_transitive` show the versions that each advisory affects when it does not affect the resolved dependency or could not be assessed. Use the `non_affecting`, `unknown` or `all` scope to list these advisories. JSON gives the ranges of every dependency advisory in `affectedRanges`.
