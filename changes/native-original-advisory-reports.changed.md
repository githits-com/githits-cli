---
"githits": none
"@githits/mcp": none
---

- **Native vulnerability details show the report each finding is based on** - Native `pkg vulns --details` and `pkg_vulns` with `details=true` print each finding's report from the source it cites: OSV, the GitHub project, the CVE List, Packagist or vcpkg. They could print the OSV record of the same ID, which can state another severity. Each report names its source, and the text says which facts a source never gives. All reports are read together, so packages with many advisories load faster and no longer run into the rate limit. In JSON, findings of vulnerability reports and upgrade reviews have the source as `advisorySource`, and the details no longer include `schemaVersion`.
