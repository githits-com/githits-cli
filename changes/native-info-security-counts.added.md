---
"githits": none
"@githits/mcp": none
---

- **Clearer vulnerability summaries in native package info** - `pkg info` and `pkg_info` split the affected count by severity, count the advisories that possibly affect bundled components or are undecided, and give the call that lists the reasons. They no longer print every undecided check. They also say when GitHub no longer serves the repository or another project uses its address. JSON has the same counts and the repository state.
