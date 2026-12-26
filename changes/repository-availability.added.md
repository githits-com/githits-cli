---
"githits": minor
"@githits/mcp": minor
---

- **Missing and replaced repositories in package info** - `githits pkg info` and MCP `pkg_info` now say when a package's GitHub repository can no longer be found, because it was made private or removed, or when another project has taken over its address. A line below the repository gives the date this was confirmed and the date its stars, forks and other facts were last read. JSON adds `github.observedAt`, `github.availability` (`AVAILABLE`, `NOT_FOUND` or `REPLACED`) and `github.availabilityCheckedAt`. A missing `availability` means the status is not confirmed.
