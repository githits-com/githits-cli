---
"githits": patch
"@githits/mcp": none
---

- **Patch the CLI HTTP client** - Published `githits` now depends on undici 7.30.4, fixing TLS servername reuse on cross-origin redirects, dropped proxy TLS options, redirect cache poisoning, cache memory exhaustion, and related request and cache faults (CVE-2026-141996, CVE-2026-141997, CVE-2026-139849, CVE-2026-133890, CVE-2026-137980, CVE-2026-139829, CVE-2026-137987, CVE-2026-139839, CVE-2026-129981, CVE-2026-139823, CVE-2026-135194, CVE-2026-132045, and CVE-2026-144348).
