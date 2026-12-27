---
"githits": minor
"@githits/mcp": minor
---

- **Verified fixes state whether they are upgrades, downgrades or prereleases** - `githits pkg vulns` and MCP `pkg_vulns` now take this from the package registry's own version rules instead of guessing it from the version number. When GitHits cannot tell whether a version is a prerelease, the report says so instead of presenting it as stable. When it has not finished checking that a fix is published, the report says so and suggests trying again. When the fix is a different build of the release an advisory names, the report gives both, as in `Upgrade to 33.8.0-android fixes it; the advisory names 33.8.0-jre, another build of the same release.` JSON output has a new `upgradePathDetails` list with the direction, prerelease status, publication check and, for such a build, `sourceNamedVersion` of every version in `upgradePaths`, for one package or several. In the JSON of a single package, `upgradePaths` now lists newer versions first and older ones after them; it used to sort all of them from oldest to newest.
