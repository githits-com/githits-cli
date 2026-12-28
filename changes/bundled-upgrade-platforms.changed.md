---
"githits": minor
"@githits/mcp": minor
---

- **What an upgrade fixes on each platform** - For PyPI packages with bundled libraries, `githits pkg vulns` and MCP `pkg_vulns`, including batches, now say what each suggested upgrade does on every affected platform (x86-64 and ARM64, glibc and musl), not only on x86-64 glibc. Platforms with the same result share one line, and platforms are named only where results differ, for example `manylinux_2_17_x86_64: Upgrade to 2.9.13 fixes 26 of 48 bundled advisories and adds 17` above `musllinux_1_2_x86_64: Upgrade to 2.9.13 fixes 3 of 16 bundled advisories and adds 37`. An upgrade that needs a newer glibc or musl says so for the platforms concerned, such as `requires musl 1.2+ on musllinux_1_1_x86_64`. When an upgrade could not be compared on a platform, the report now also says what to do next. `--verbose` (MCP `verbose=true`) adds the result for each bundled library and platform, and the checks behind each unknown outcome. JSON with `--verbose` or `--details` adds `candidates[].profiles`, with each platform's verdict and reason, wheel, required glibc or musl version, counts and checks; default JSON is unchanged.
