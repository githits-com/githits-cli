---
"githits": patch
"@githits/mcp": patch
---

- **Package info JSON** - When GitHits skips the newest release of a package, for example because it is deprecated, `githits pkg info --json` and `pkg_info` now report the security result as `vulnerabilities.affectsSelectedVersion`, for the release in `version`. Before, the result appeared as `vulnerabilities.affectsLatest`, as if the newest release had been checked. Nothing changes when the newest release is the one checked.
