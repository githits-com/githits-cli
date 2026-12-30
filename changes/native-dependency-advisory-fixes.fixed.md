---
"githits": none
"@githits/mcp": none
---

- **Advisory fixes for non-affecting dependency findings** - Native `pkg vulns --transitive --verbose` and `pkg_vulns` with `include_transitive` and `verbose` list the versions that fix an advisory under `advisory fixes` when a dependency finding does not affect the resolved version or could not be assessed. Affected findings keep `nearest fix` and `other fixes`.
