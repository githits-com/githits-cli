---
"githits": none
"@githits/mcp": none
---

- **Complete native vulnerability details when OSV only has an alias** - Native `pkg vulns --details` and `pkg_vulns` with `details=true` show the original advisory of a finding, if available, when OSV has no record under its ID. Before, one such finding made the whole report fail with `The public API returned an invalid response.`, for example for `packagist:symfony/security-bundle@2.3.29`. If one advisory text cannot be read, the report says so for that finding and still shows the others.
