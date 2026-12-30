---
"githits": none
"@githits/mcp": none
---

- **Native upgrade reviews say what is unsettled about an advisory** - When GitHub's reviewed advisory and the project's own advisory disagree about a fix, `pkg upgrade-review` and `pkg_upgrade_review` text says so for the affected release. Verbose text also says why an advisory's result is open, such as a version range that could not be evaluated. Verbose JSON adds `assessmentStatus` and `assessmentReasons` to the advisories of the current and target release that have open checks.
