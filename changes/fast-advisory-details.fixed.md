---
"githits": patch
"@githits/mcp": patch
---

- **Full advisory texts load quickly for packages with many advisories** - `githits pkg vulns --details` and MCP `pkg_vulns` with `details: true` took minutes, or timed out, for packages with well over a hundred advisories, such as `pypi:opencv-python` and `pypi:memray`. Text output for them now usually takes well under a minute. JSON output can take longer, because it also includes the evidence for every match.
