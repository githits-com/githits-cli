---
"githits": patch
"@githits/mcp": patch
---

- **Undecided advisories of bundled libraries are no longer called package advisories** - `githits pkg vulns` and MCP `pkg_vulns` reports for one package said, for example, `3 package advisories undecided.` when all three were about a bundled library, and then counted the same three again as bundled advisories. That line is gone in this case. When advisories can concern the package itself, the report says `GitHits could not determine whether 2 advisories apply to the package or to bundled files it could not identify.`, unless it already lists them with their reasons. With `--scope unknown` or `--scope all` (MCP `advisory_scope`), an advisory that is undecided only for bundled libraries names them, for example `Undecided for bundled curl 8.23.0 (manylinux_2_28_aarch64, manylinux_2_28_x86_64).`, and `--scope unknown` says how many of the listed advisories are about bundled components. JSON adds `undecidedOutsideComponentsCount` to the summary; `unknownVulnerabilityCount` is unchanged and still counts both kinds.
