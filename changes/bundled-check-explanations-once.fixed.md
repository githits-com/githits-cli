---
"githits": patch
"@githits/mcp": patch
---

- **Bundled library checks explained once** - Verbose vulnerability reports (`githits pkg vulns --verbose`, MCP `pkg_vulns` with `verbose=true`), for single packages and batches, no longer follow the reason for a group of undecided advisories with a sentence per advisory that says the same, for the installed release and for suggested upgrades. Reports also say how many advisories depend on an optional feature of a bundled library where that differs by platform, as in `On manylinux_2_17_aarch64: 25 advisories require an optional feature that may be disabled`. JSON output is unchanged.
