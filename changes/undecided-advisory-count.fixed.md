---
"githits": patch
"@githits/mcp": patch
---

- **The number of undecided advisories is right** - In `githits pkg vulns` and MCP `pkg_vulns` text, for single packages, batches and suggested upgrades, the heading above advisories GitHits could not decide now counts each advisory once, for example `14 undecided advisories`. It counted checks, so it was too low when one check covered several advisories and too high when one advisory had several checks.
