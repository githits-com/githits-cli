---
"githits": none
"@githits/mcp": none
---

- **Breaking change at native cutover** - Replace `githits code files` with `githits list -R <target> [paths...]` and `githits code read` with `githits read <target> <path>`. For the case-insensitive literal matching of `githits code grep`, use `githits grep -Fi <pattern> <target>` and move any directory prefix to `--path-prefix <prefix>`. Grep now exits zero on a successful search with no matches. `githits code diff` stays available.
