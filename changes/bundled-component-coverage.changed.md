---
"githits": patch
"@githits/mcp": patch
---

- **One line per bundled component with unresolved advisories** - In `githits pkg vulns` and MCP `pkg_vulns`, including batches, default output lists each bundled component whose advisories GitHits could not resolve once, with their number and up to three example advisories (in the CLI, a `githits vulns` command), instead of one paragraph per reason. Use `--verbose` (MCP `verbose=true`) for the reasons; verbose output also keeps every listed check. A row also says how many advisories GitHits is still checking. Unresolved checks in `pkg vulns`, `pkg info` and their MCP tools now say when GitHits is still checking and when to read again, when a new request after a given time can help, and nothing about retrying once the checks have stopped; default `pkg vulns` output leaves the times of a component's checks to `--verbose`. JSON output adds `componentCoverage` to each report and `progress` to each coverage gap; verbose and batch JSON also give the gap's bundled component, version, platform and advisory count.
