---
"githits": none
"@githits/mcp": none
---

- **Native vulnerability details survive a missing advisory text** - One finding without a readable advisory text no longer makes native `pkg vulns --details` and `pkg_vulns` with `details=true` fail with `The public API returned an invalid response.`, for example for `packagist:symfony/security-bundle@2.3.29`. The report says so for that finding and still shows the others.
