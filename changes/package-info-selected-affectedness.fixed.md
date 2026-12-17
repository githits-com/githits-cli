---
"githits": patch
"@githits/mcp": patch
---

- **Package info JSON** - When the default lookup skips the registry latest, read `vulnerabilities.affectsSelectedVersion` for the release in `version`. The response now omits `vulnerabilities.affectsLatest` in that case.
