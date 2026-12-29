---
"githits": patch
"@githits/mcp": patch
---

- **Faster verbose vulnerability reports** - Verbose reports for packages with many bundled findings finish much faster. `githits pkg vulns pypi:opencv-python@5.1.0.95 --verbose` took about 7 minutes and now takes under one. The report itself is unchanged.
