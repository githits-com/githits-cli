---
"githits": patch
"@githits/mcp": patch
---

- **Where bundled libraries came from** - `githits pkg vulns` and MCP `pkg_vulns`, including batches, now say when a bundled library is a verified Linux distribution build (for example `Verified distribution build: centos:7 krb5-libs 0:1.15.1-55.el7_9 (x86_64)`) or when the package's SBOM only declares one, in which case the output says GitHits has not checked that package for the fix. Components whose files all have a verified build are no longer listed under "Vendor patches not checked". With `--verbose` (MCP `verbose=true`), each origin also lists its files, source package, package URL and SBOM location, and with `--scope non_affecting` or `--scope all` (MCP `advisory_scope`) each advisory the distribution fixed shows the fixed release, the publisher and links to the erratum and notice. JSON output adds `distributionOrigins` to bundled groups, component coverage rows, coverage gaps and evidence members, and `supportingReferences` to evidence.
