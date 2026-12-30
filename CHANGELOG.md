# Changelog

All notable GitHits CLI and public package changes are recorded here. Unreleased
changes use independent files under [`changes/`](changes/README.md) and are
consolidated here only during release preparation. Dated, versioned sections
are historical records and change only to correct blatant factual errors.

## [githits 0.50.1] - 2026-12-30

### Fixed

- **Conflicting advisory sources explained** - When independent sources disagree about whether a release is affected, vulnerability reports and upgrade reviews now say so and advise checking the sources before choosing a fix. Previously the text left this reason out.
- **Two more incomplete-check reasons explained** - Vulnerability reports, batches, `pkg info` and verbose upgrade reviews now say when a reviewed advisory could not be verified against the maintainer's repository and revision, and when an advisory's prerelease fix version could not be matched to a published version, so that fix is not recommended yet. Previously these reasons were left out of the text. Verbose upgrade reviews also give the reasons that the installed or target release's own check reports, not only those of the compared advisory.
- **Source reports no longer all labelled OSV** - With `--details` (MCP `details: true`), the source section of a vulnerability report is now headed "Current advisory reports". Each record's schema line reads "Source schema", and a missing record reads "Current source record unavailable". The option's help, the MCP tool descriptions and the package skill no longer say the reports come from OSV. Source records can also come from the CVE List, so the OSV label was wrong for some entries.
- **Hint for full advisory texts** - Vulnerability reports no longer say that `--details` (`details=true` in MCP) leaves out bundled components. That option prints their advisory texts too.
- **Bundled files listed once in verbose reports** - Verbose `pkg vulns` and `pkg_vulns` text no longer repeats the files of a bundled library when a second group of its advisories, such as those that need an optional feature, matches the same files through other publishers. That group now says `(listed above; matched from CVE List, OSV)`. Groups that match different files still list their own.
- **Faster verbose vulnerability reports** - Verbose reports (`githits pkg vulns --verbose`, or MCP `pkg_vulns` with `verbose=true`) for packages with many bundled findings finish much faster, because they load up to 100 bundled findings per request. `githits pkg vulns pypi:opencv-python@5.1.0.95 --verbose` took about 7 minutes and now takes about 11 seconds. The report itself is unchanged.
- **Long reports survive a sign-in renewal** - When your sign-in expires while a long vulnerability report or changelog is loading, only the refused request is repeated. Previously the whole report started again, and it failed if the sign-in expired a second time. Checks of several packages at once now renew the sign-in too, instead of marking their longer advisory lists incomplete, and fail with a sign-in error if the renewed sign-in is refused too. `pkg info` (`pkg_info` in MCP) for one package now also renews the sign-in and tries once more when the answer contains another error besides the expired sign-in; previously it failed with that other error.

## [@githits/mcp 0.50.1] - 2026-12-30

### Fixed

- **Conflicting advisory sources explained** - When independent sources disagree about whether a release is affected, vulnerability reports and upgrade reviews now say so and advise checking the sources before choosing a fix. Previously the text left this reason out.
- **Two more incomplete-check reasons explained** - Vulnerability reports, batches, `pkg info` and verbose upgrade reviews now say when a reviewed advisory could not be verified against the maintainer's repository and revision, and when an advisory's prerelease fix version could not be matched to a published version, so that fix is not recommended yet. Previously these reasons were left out of the text. Verbose upgrade reviews also give the reasons that the installed or target release's own check reports, not only those of the compared advisory.
- **Source reports no longer all labelled OSV** - With `--details` (MCP `details: true`), the source section of a vulnerability report is now headed "Current advisory reports". Each record's schema line reads "Source schema", and a missing record reads "Current source record unavailable". The option's help, the MCP tool descriptions and the package skill no longer say the reports come from OSV. Source records can also come from the CVE List, so the OSV label was wrong for some entries.
- **Hint for full advisory texts** - Vulnerability reports no longer say that `--details` (`details=true` in MCP) leaves out bundled components. That option prints their advisory texts too.
- **Bundled files listed once in verbose reports** - Verbose `pkg vulns` and `pkg_vulns` text no longer repeats the files of a bundled library when a second group of its advisories, such as those that need an optional feature, matches the same files through other publishers. That group now says `(listed above; matched from CVE List, OSV)`. Groups that match different files still list their own.
- **Faster verbose vulnerability reports** - Verbose reports (`githits pkg vulns --verbose`, or MCP `pkg_vulns` with `verbose=true`) for packages with many bundled findings finish much faster, because they load up to 100 bundled findings per request. `githits pkg vulns pypi:opencv-python@5.1.0.95 --verbose` took about 7 minutes and now takes about 11 seconds. The report itself is unchanged.
- **Long reports survive a sign-in renewal** - When your sign-in expires while a long vulnerability report or changelog is loading, only the refused request is repeated. Previously the whole report started again, and it failed if the sign-in expired a second time. Checks of several packages at once now renew the sign-in too, instead of marking their longer advisory lists incomplete, and fail with a sign-in error if the renewed sign-in is refused too. `pkg info` (`pkg_info` in MCP) for one package now also renews the sign-in and tries once more when the answer contains another error besides the expired sign-in; previously it failed with that other error.

## [githits 0.50.0] - 2026-12-29

### Added

- **Bundled libraries that are possibly affected** - `githits pkg vulns` and MCP `pkg_vulns`, including batches, now show the advisories whose published version ranges include a bundled library's version when GitHits could not confirm that the shipped code is affected. They have their own section, `Possibly affected bundled components`, below the affected ones and in the same layout: each library, version and platform with its advisory and severity counts, for example `libxml2 2.12.9: 3 advisories, 1 medium, 2 low (highest 5.6)`. Until now these were only part of the number GitHits could not determine; that number now covers the remaining advisories. When no advisory is confirmed, the first lines say how many possibly affect bundled libraries. A severity filter does not apply to this section, and its rows then say `of any severity`. `--verbose` (MCP `verbose=true`) lists every advisory ID, most severe first, and gives the reasons they are undecided, grouped by cause. JSON adds `versionMatchedAdvisoryIds`, `versionMatchedAdvisoryCount` and `versionMatchedSeveritySummary` to each `componentCoverage` row.

### Changed

- **What an upgrade fixes on each platform** - For PyPI packages with bundled libraries, `githits pkg vulns` and MCP `pkg_vulns`, including batches, now say what each suggested upgrade does on every affected platform (x86-64 and ARM64, glibc and musl), not only on x86-64 glibc. Platforms with the same result share one line, and platforms are named only where results differ, for example `manylinux_2_17_x86_64: Upgrade to 2.9.13 fixes 26 of 48 bundled advisories and adds 17` above `musllinux_1_2_x86_64: Upgrade to 2.9.13 fixes 3 of 16 bundled advisories and adds 37`. An upgrade that needs a newer glibc or musl says so for the platforms concerned, such as `requires musl 1.2+ on musllinux_1_1_x86_64`. When an upgrade could not be compared on a platform, the report now also says what to do next. `--verbose` (MCP `verbose=true`) adds the result for each bundled library and platform, and the checks behind each unknown outcome. JSON with `--verbose` or `--details` adds `candidates[].profiles`, with each platform's verdict and reason, wheel, required glibc or musl version, counts and checks; default JSON does not include it.
- **Verified fixes state whether they are upgrades, downgrades or prereleases** - `githits pkg vulns` and MCP `pkg_vulns` now take this from the package registry's own version rules instead of guessing it from the version number. When GitHits cannot tell whether a version is a prerelease, the report says so instead of presenting it as stable. When it has not finished checking that a fix is published, the report says so and suggests trying again. When the fix is a different build of the release an advisory names, the report gives both, as in `Upgrade to 33.8.0-android fixes it; the advisory names 33.8.0-jre, another build of the same release.` JSON output has a new `upgradePathDetails` list with the direction, prerelease status, publication check and, for such a build, `sourceNamedVersion` of every version in `upgradePaths`, for one package or several. In the JSON of a single package, `upgradePaths` now lists newer versions first and older ones after them; it used to sort all of them from oldest to newest.
- **Severity and possibly affecting advisories in package info** - `githits pkg info` and MCP `pkg_info`, including batches, now split the advisories that affect a version by severity, as in `28 affect this version (2 critical, 8 high, 10 medium, 8 low)`. They also say how many more possibly affect bundled components because their published version ranges include the bundled version, for example `3 more possibly affect bundled components (1 medium, 2 low).` The count of other undecided bundled advisories no longer includes advisories already counted as affecting the version, and appears only when some advisory is confirmed. Undecided advisories outside the listed bundled components are now said to apply `to the package or to bundled files it could not identify`, not to the package itself. Undecided advisories of bundled components are no longer stated a second time as `3 advisories could not be evaluated for this version.` With `--verbose` (MCP `verbose=true`), the undecided advisories are no longer counted per component; the `githits pkg vulns ... --verbose` command (MCP: `pkg_vulns` call) below the counts lists them. JSON adds `affectedSeveritySummary`, `affectedMalwareCount`, `undecidedBundledAdvisoryCount`, `versionMatchedBundledAdvisoryCount` and `versionMatchedBundledSeveritySummary` to `vulnerabilities`.
- **Upgrade reviews accept `latest`, short versions and wildcards, and name the release they used** - Either version in `githits pkg upgrade-review` and MCP `pkg_upgrade_review` can be exact, `latest`, short such as `5` or `0.9`, or a wildcard such as `5.x`. The report shows the release and what you asked for, as in `npm:express 4.17.1 -> 5.1.0 (requested 5.1) (major)`, and its follow-up commands use that release. JSON adds `currentResolvedVersion` and `targetResolvedVersion` next to the requested `currentVersion` and `targetVersion`. When a version or package cannot be found, that entry says `Not reviewed` with the reason instead of listing zero findings, and the rest of the batch is still reviewed.
- **More advisory details in batch vulnerability checks** - With several targets, `githits pkg vulns` and MCP `pkg_vulns` text now shows for each target the version ranges that matched the package's own advisories, where a single-package report shows them, and a `Related vulnerabilities` section with the title, severity, ranges and fixes of advisories not proven to apply to the package, including the vcpkg port version whose source has a verified fix. It also shows which upstream releases fix the bundled advisories, for example `Upstream: 3 fixed in 1.22.3, 5 in 1.22.4, 5 unknown`. With `--verbose` (MCP `verbose=true`), each advisory that affects a bundled library is listed with its severity and title instead of only its ID. Until now such related advisories appeared only as `1 undecided advisory`. Bundled and related advisories in a batch do not link their sources; `githits vulns <ID>` or a single-package report with `--verbose` does. This changes text output only.

### Fixed

- **Undecided advisories of bundled libraries are no longer called package advisories** - `githits pkg vulns` and MCP `pkg_vulns` reports for one package said, for example, `3 package advisories undecided.` when all three were about a bundled library, and then counted the same three again as bundled advisories. That line is gone in this case. When advisories can concern the package itself, the report says `GitHits could not determine whether 2 advisories apply to the package or to bundled files it could not identify.` The CLI leaves this out when the report already lists them with their reasons; MCP then keeps it to name the `advisory_scope` that adds their severity and affected ranges. With `--scope unknown` or `--scope all` (MCP `advisory_scope`), advisories that are undecided only for bundled libraries follow the others under a heading that names the library, for example `Undecided for bundled curl 8.23.0 (manylinux_2_28_aarch64, manylinux_2_28_x86_64):`, and `--scope unknown` says how many of the listed advisories are only about bundled components. JSON adds `undecidedOutsideComponentsCount` to the summary; `unknownVulnerabilityCount` is unchanged and still counts both kinds. When a scope has no advisories, the report now says so plainly: `--scope unknown` says `No known advisories affect this version, and none are undecided.` instead of `No advisories matching the filter affect this version.`, and `--scope all`, `non-affecting` and `disputed` say which advisories the package has none of. The first line of a batch no longer counts a package among those `with no known advisories` while an advisory for one of its bundled libraries is undecided.
- **Shorter vulnerability reports with less repetition** - `githits pkg vulns` and MCP `pkg_vulns`, for single packages and batches, group what several platforms of a bundled library have in common: a check that is incomplete on only some of them no longer splits their entry and names its platforms, as in `Check incomplete (musllinux_1_2_x86_64): ...`. Where platforms differ in how many advisories depend on an optional feature of the library, the report gives the number, as in `On manylinux_2_17_aarch64: 25 advisories require an optional feature that may be disabled`. With `--verbose` (MCP `verbose=true`), wheels, distribution builds, advisory titles and long ID lists are listed once and referred to later. The reason for a group of undecided advisories is no longer followed by a sentence per advisory that says the same, and a suggested upgrade that leaves the same advisories undecided for the same reasons points to the installed release. An upgrade's undecided advisories no longer include ones it is already confirmed to have. Verified distribution builds of a bundled library that differ only in their release share one line, as in `Verified distribution builds: centos:7 krb5-libs 0:1.15.1-50.el7, 0:1.15.1-51.el7_9 (x86_64)`, instead of repeating the platform and package for each. This changes text output only.
- **Nested release notes stay a list in upgrade reviews** - `githits pkg upgrade-review` and MCP `pkg_upgrade_review` now show nested items of a release note as an indented list instead of running them together in one paragraph. This changes text output only; with `--verbose` (MCP `verbose=true`), nested items were already shown as a list.
- **Shorter paths when your home folder is a link** - `githits init` and `githits init uninstall` now show files in your home folder as `~/...` when that folder is itself a symbolic link. Messages about links that uninstall keeps, tools that share a config file and links to missing files showed the full resolved path instead.

## [@githits/mcp 0.50.0] - 2026-12-29

### Added

- **Bundled libraries that are possibly affected** - `githits pkg vulns` and MCP `pkg_vulns`, including batches, now show the advisories whose published version ranges include a bundled library's version when GitHits could not confirm that the shipped code is affected. They have their own section, `Possibly affected bundled components`, below the affected ones and in the same layout: each library, version and platform with its advisory and severity counts, for example `libxml2 2.12.9: 3 advisories, 1 medium, 2 low (highest 5.6)`. Until now these were only part of the number GitHits could not determine; that number now covers the remaining advisories. When no advisory is confirmed, the first lines say how many possibly affect bundled libraries. A severity filter does not apply to this section, and its rows then say `of any severity`. `--verbose` (MCP `verbose=true`) lists every advisory ID, most severe first, and gives the reasons they are undecided, grouped by cause. JSON adds `versionMatchedAdvisoryIds`, `versionMatchedAdvisoryCount` and `versionMatchedSeveritySummary` to each `componentCoverage` row.

### Changed

- **What an upgrade fixes on each platform** - For PyPI packages with bundled libraries, `githits pkg vulns` and MCP `pkg_vulns`, including batches, now say what each suggested upgrade does on every affected platform (x86-64 and ARM64, glibc and musl), not only on x86-64 glibc. Platforms with the same result share one line, and platforms are named only where results differ, for example `manylinux_2_17_x86_64: Upgrade to 2.9.13 fixes 26 of 48 bundled advisories and adds 17` above `musllinux_1_2_x86_64: Upgrade to 2.9.13 fixes 3 of 16 bundled advisories and adds 37`. An upgrade that needs a newer glibc or musl says so for the platforms concerned, such as `requires musl 1.2+ on musllinux_1_1_x86_64`. When an upgrade could not be compared on a platform, the report now also says what to do next. `--verbose` (MCP `verbose=true`) adds the result for each bundled library and platform, and the checks behind each unknown outcome. JSON with `--verbose` or `--details` adds `candidates[].profiles`, with each platform's verdict and reason, wheel, required glibc or musl version, counts and checks; default JSON does not include it.
- **Verified fixes state whether they are upgrades, downgrades or prereleases** - `githits pkg vulns` and MCP `pkg_vulns` now take this from the package registry's own version rules instead of guessing it from the version number. When GitHits cannot tell whether a version is a prerelease, the report says so instead of presenting it as stable. When it has not finished checking that a fix is published, the report says so and suggests trying again. When the fix is a different build of the release an advisory names, the report gives both, as in `Upgrade to 33.8.0-android fixes it; the advisory names 33.8.0-jre, another build of the same release.` JSON output has a new `upgradePathDetails` list with the direction, prerelease status, publication check and, for such a build, `sourceNamedVersion` of every version in `upgradePaths`, for one package or several. In the JSON of a single package, `upgradePaths` now lists newer versions first and older ones after them; it used to sort all of them from oldest to newest.
- **Severity and possibly affecting advisories in package info** - `githits pkg info` and MCP `pkg_info`, including batches, now split the advisories that affect a version by severity, as in `28 affect this version (2 critical, 8 high, 10 medium, 8 low)`. They also say how many more possibly affect bundled components because their published version ranges include the bundled version, for example `3 more possibly affect bundled components (1 medium, 2 low).` The count of other undecided bundled advisories no longer includes advisories already counted as affecting the version, and appears only when some advisory is confirmed. Undecided advisories outside the listed bundled components are now said to apply `to the package or to bundled files it could not identify`, not to the package itself. Undecided advisories of bundled components are no longer stated a second time as `3 advisories could not be evaluated for this version.` With `--verbose` (MCP `verbose=true`), the undecided advisories are no longer counted per component; the `githits pkg vulns ... --verbose` command (MCP: `pkg_vulns` call) below the counts lists them. JSON adds `affectedSeveritySummary`, `affectedMalwareCount`, `undecidedBundledAdvisoryCount`, `versionMatchedBundledAdvisoryCount` and `versionMatchedBundledSeveritySummary` to `vulnerabilities`.
- **Upgrade reviews accept `latest`, short versions and wildcards, and name the release they used** - Either version in `githits pkg upgrade-review` and MCP `pkg_upgrade_review` can be exact, `latest`, short such as `5` or `0.9`, or a wildcard such as `5.x`. The report shows the release and what you asked for, as in `npm:express 4.17.1 -> 5.1.0 (requested 5.1) (major)`, and its follow-up commands use that release. JSON adds `currentResolvedVersion` and `targetResolvedVersion` next to the requested `currentVersion` and `targetVersion`. When a version or package cannot be found, that entry says `Not reviewed` with the reason instead of listing zero findings, and the rest of the batch is still reviewed.
- **More advisory details in batch vulnerability checks** - With several targets, `githits pkg vulns` and MCP `pkg_vulns` text now shows for each target the version ranges that matched the package's own advisories, where a single-package report shows them, and a `Related vulnerabilities` section with the title, severity, ranges and fixes of advisories not proven to apply to the package, including the vcpkg port version whose source has a verified fix. It also shows which upstream releases fix the bundled advisories, for example `Upstream: 3 fixed in 1.22.3, 5 in 1.22.4, 5 unknown`. With `--verbose` (MCP `verbose=true`), each advisory that affects a bundled library is listed with its severity and title instead of only its ID. Until now such related advisories appeared only as `1 undecided advisory`. Bundled and related advisories in a batch do not link their sources; `githits vulns <ID>` or a single-package report with `--verbose` does. This changes text output only.

### Fixed

- **Undecided advisories of bundled libraries are no longer called package advisories** - `githits pkg vulns` and MCP `pkg_vulns` reports for one package said, for example, `3 package advisories undecided.` when all three were about a bundled library, and then counted the same three again as bundled advisories. That line is gone in this case. When advisories can concern the package itself, the report says `GitHits could not determine whether 2 advisories apply to the package or to bundled files it could not identify.` The CLI leaves this out when the report already lists them with their reasons; MCP then keeps it to name the `advisory_scope` that adds their severity and affected ranges. With `--scope unknown` or `--scope all` (MCP `advisory_scope`), advisories that are undecided only for bundled libraries follow the others under a heading that names the library, for example `Undecided for bundled curl 8.23.0 (manylinux_2_28_aarch64, manylinux_2_28_x86_64):`, and `--scope unknown` says how many of the listed advisories are only about bundled components. JSON adds `undecidedOutsideComponentsCount` to the summary; `unknownVulnerabilityCount` is unchanged and still counts both kinds. When a scope has no advisories, the report now says so plainly: `--scope unknown` says `No known advisories affect this version, and none are undecided.` instead of `No advisories matching the filter affect this version.`, and `--scope all`, `non-affecting` and `disputed` say which advisories the package has none of. The first line of a batch no longer counts a package among those `with no known advisories` while an advisory for one of its bundled libraries is undecided.
- **Shorter vulnerability reports with less repetition** - `githits pkg vulns` and MCP `pkg_vulns`, for single packages and batches, group what several platforms of a bundled library have in common: a check that is incomplete on only some of them no longer splits their entry and names its platforms, as in `Check incomplete (musllinux_1_2_x86_64): ...`. Where platforms differ in how many advisories depend on an optional feature of the library, the report gives the number, as in `On manylinux_2_17_aarch64: 25 advisories require an optional feature that may be disabled`. With `--verbose` (MCP `verbose=true`), wheels, distribution builds, advisory titles and long ID lists are listed once and referred to later. The reason for a group of undecided advisories is no longer followed by a sentence per advisory that says the same, and a suggested upgrade that leaves the same advisories undecided for the same reasons points to the installed release. An upgrade's undecided advisories no longer include ones it is already confirmed to have. Verified distribution builds of a bundled library that differ only in their release share one line, as in `Verified distribution builds: centos:7 krb5-libs 0:1.15.1-50.el7, 0:1.15.1-51.el7_9 (x86_64)`, instead of repeating the platform and package for each. This changes text output only.
- **Nested release notes stay a list in upgrade reviews** - `githits pkg upgrade-review` and MCP `pkg_upgrade_review` now show nested items of a release note as an indented list instead of running them together in one paragraph. This changes text output only; with `--verbose` (MCP `verbose=true`), nested items were already shown as a list.

## [githits 0.49.0] - 2026-12-28

### Added

- **Self-hosted GitLab repository targets** - Use full repository URLs from supported self-hosted GitLab instances. GitHits also accepts SSH clone URLs from supported hosts and resolves them to HTTPS.
- **More setup targets** - Configure GitHits for GitHub Copilot CLI, VS Code Insiders and Devin CLI or Devin Local with `githits init`. VS Code and Insiders share guidance. Copilot CLI setup follows the active project file. Devin setup respects personal overrides. When creating `.mcp.json`, setup preserves an active hosted GitHits connection from `.github/mcp.json` even when Copilot is absent.
- **Vulnerability finding analysis** - `githits pkg vulns` now explains which evidence settled a direct advisory or why sources still disagree. Single and batch reports identify decisive fix commits. Verbose output shows conflicting source claims, links and remaining checks. JSON adds `analysis` to findings and reports unavailable explanations with `analysisError` on the affected finding. This analysis covers direct findings only.
- **Disputed exclusions** - Single and batch reports flag direct advisories that GitHits excluded even though a source says the checked release is affected. Use `githits pkg vulns <package@version> --scope disputed` on one release to review those findings. JSON includes `nonAffectingDisagreementCount` in the summary and each batch assessment.
- **Repository availability** - `githits pkg info` reports when a GitHub repository is missing or another project has taken over its address. It shows when GitHits checked the address and last read the repository metadata. JSON adds `github.observedAt`, `github.availability` and `github.availabilityCheckedAt`. An absent availability field means the status is unconfirmed.
- **Bundled library origins** - `githits pkg vulns` distinguishes verified Linux distribution builds from origins declared only in an SBOM. Reports identify files and platforms where vendor patches remain unchecked. Verbose output includes file paths, source packages and evidence for distribution fixes. JSON adds `distributionOrigins`, `componentOrigins` in compact gap counts, member counts and `supportingReferences`.

### Changed

- **Grok Build (Cursor)** - Setup uses the new desktop name and shows separate sign-in steps for the desktop app, terminal UI and legacy Cursor CLI. Existing `cursor` IDs and MCP configuration paths stay the same.
- **Vulnerability report layout** - Single reports and each batch target group findings, upgrade guidance and advisory sources together. Titles appear on their own lines. Bundled summaries list every affected advisory ID. Undecided checks list the relevant IDs, with bundled details available through `--verbose`. A check about one advisory outside a bundled component links directly to the corresponding `githits vulns` command.
- **Upgrade guidance** - `githits pkg vulns` leads with affected advisory counts by severity and explains what a verified upgrade fixes. It flags prereleases and older versions, identifies when no upgrade is confirmed and distinguishes incomplete checks from a clean result. The upgrade review uses the first named version.
- **Findings by severity** - Reports with four or more findings use shorter rows and keep every finding, most severe first. With `--transitive`, reports list every dependency finding and its nearest reported fix or affected range. Compact package warnings and deprecation reasons now show up to 320 characters, with full text in verbose output.
- **Batch and bundled findings** - Each target shows the package's own advisories first, then affected bundled components with severity counts by version. Checks about the entire release come last. Use `--verbose` for new and undecided advisories in suggested upgrades.
- **Bundled checks** - `githits pkg info` and `githits pkg vulns` summarize undecided bundled advisories and show when checks are still running. Use `--verbose` for IDs, reasons, next steps and retry times. JSON adds `componentCoverage` to reports and upgrade candidates, `progress` to coverage gaps and `undecidedAdvisoryIds` to gap details or compact counts. Batch upgrade data includes package checks, candidate versions and remaining, introduced and unresolved advisory IDs.
- **Platform-specific findings** - Reports separate Python wheels when affected advisories or undecided counts differ. An upgrade comparison names the wheel it checked and explains any missing comparisons for other platforms.
- **Advisory sources** - Package and vulnerability reports name the sources checked, those with no records and those GitHits could not check. Verbose output adds source update times.
- **Evidence and caveats** - Verbose reports list files once per bundled library and identify which publishers matched each file. Caveats identify the advisories and platforms they apply to. Verbose JSON adds `sourcePublisher` to bundled matches and package advisory evidence.
- **Pinned CLI in the Claude plugin** - The Claude Code plugin's CLI skills run the GitHits CLI at the plugin's own version (`npx -y githits@<version>`) instead of the latest release. The plugin ships a lockfile, so Claude Code installs that exact CLI and its dependencies, with install scripts disabled, when the plugin is installed or updated. Other agents' skills are unchanged.
- **Claude plugin lock check in CI** - CI checks the Claude plugin's lockfile against the published CLI or the tarball prepared for release. If the lock is stale, the build fails and attaches the corrected lockfile with instructions for applying it.
- **Codex plugin detection** - User-level `githits init` now reuses the official GitHits plugin when Codex reports it installed and enabled, avoiding a duplicate MCP entry. Existing direct settings, project setup and explicit `--local` keep their usual behavior.
- **Pi setup and uninstall** - `githits init` uses the MCP support built into Pi 0.99 and later when `pi-mcp-adapter` is not installed. Older versions and existing adapter setups work as before. `githits uninstall` now removes only the GitHits entry and leaves `pi-mcp-adapter` installed, since other MCP servers may use it.

### Fixed

- **Number keys in setup and uninstall** - In the npm CLI, pressing a number for a disabled tool now shows a warning and leaves the selection unchanged.
- **Repository tags** - File listings and annotated file reads now show the requested tag alongside the commit it resolved to. Follow-up reads stay pinned to the commit.
- **Config and sign-in files** - Empty or whitespace-only `XDG_CONFIG_HOME` and `APPDATA` now use the default per-user directory. If you used file storage with a blank override, check previous working directories for misplaced GitHits credentials under `githits/auth`. Remove those files manually, as logout no longer finds them. You may need to run `githits login` again.
- **Undecided advisory counts** - Single and batch reports count each undecided advisory once, even when one check covers several advisories or several checks cover the same advisory.
- **Reasons for undecided advisories** - Reports give the reported reason and next step for each undecided advisory. They group checks only when both match. Bundled checks show these details in verbose output.
- **Windows setup** - When a host check times out or is cancelled, `githits init` now stops child processes launched by Windows command shims so they do not hold setup directories open or delay exit.
- **Onboarding sign-in recovery** - When GitHits cannot save a refreshed session, the onboarding skill asks before signing in again and keeps the required `--force` flag on retries. It explains how to correct invalid settings without asking for their values.
- **Codex plugin timeouts** - If Codex takes too long to list plugins, `githits init` skips Codex and shows how to retry. This avoids adding a duplicate MCP connection while allowing other selected tools to finish setup.
- **Cline CLI setup** - `githits init` and `githits uninstall` honor `CLINE_DATA_DIR` and `CLINE_DIR` when no explicit MCP settings file is set. Setup identifies the CLI and shows how to authorize GitHits with `cline mcp`.
- **Gemini CLI guidance** - Setup, repair, and removal follow `GEMINI_CLI_HOME` for user skills and `GEMINI.md`. Local MCP startup also checks this profile for installed skill updates. Project guidance stays in the project.
- **VS Code discovery** - Setup recognizes VS Code and Insiders desktop launchers before first use. In WSL, setup only checks existing Linux profiles to avoid installing VS Code Server. Setup and removal follow the editor data directory, including `VSCODE_APPDATA`, portable mode and Linux `XDG_CONFIG_HOME`.
- **Bundled vulnerabilities in batch results** - `githits pkg vulns` shows bundled component findings separately from direct findings for each pinned release, along with candidate upgrades and any remaining checks.
- **Unsupported repository hosts** - When GitHits cannot use a repository's host, `list`, `read`, `grep`, `search` and `code diff` explain why and suggest a public mirror on a supported host or contacting support@githits.com to request support for the host. If a repository URL is malformed, GitHits asks you to check its public HTTPS clone URL.
- **Antigravity CLI detection** - `githits init` now offers Google Antigravity when it finds `agy` on PATH or the CLI settings directory, even without the desktop app.
- **Codex global instructions under `CODEX_HOME`** - `githits init` and `githits uninstall` now write, repair, and remove Codex CLI user-level `AGENTS.md` instructions under `CODEX_HOME` (including relative paths) when set, matching Codex `config.toml` resolution while leaving shared skills and project-level paths unchanged.
- **Codex guidance overrides** - `githits init` now tells you when Codex reads `AGENTS.override.md` in place of the `AGENTS.md` file where setup installs GitHits guidance. Setup leaves your override file alone.
- **Codex cleanup** - Uninstall can remove a direct GitHits entry from the active Codex configuration after you remove the Codex executable.
- **CLI detection** - Setup recognizes Kiro CLI, Cline CLI and Hermes Agent before their settings directories exist.
- **Existing MCP configuration** - Setup follows OpenCode, Kilo, Cline and Zed configuration directories. OpenCode instructions now follow its active settings. Unrelated settings files can coexist. Conflicting GitHits entries block guidance for the affected tool. Uninstall checks all supported locations in the selected scope, including previous Windows MCP paths for OpenCode and Zed. It reports unreadable files and continues cleanup in readable ones.

## [@githits/mcp 0.49.0] - 2026-12-28

### Added

- **Self-hosted GitLab repository targets** - Use full repository URLs from supported self-hosted GitLab instances. GitHits also accepts SSH clone URLs from supported hosts and resolves them to HTTPS.
- **Vulnerability finding analysis** - `pkg_vulns` now explains which evidence settled a direct advisory or why sources still disagree. Single and batch reports identify decisive fix commits. Verbose output shows conflicting source claims, links and remaining checks. JSON adds `analysis` to findings and reports unavailable explanations with `analysisError` on the affected finding. This analysis covers direct findings only.
- **Disputed exclusions** - Single and batch reports flag direct advisories that GitHits excluded even though a source says the checked release is affected. Use `pkg_vulns` with `advisory_scope: "disputed"` on one release to review those findings. JSON includes `nonAffectingDisagreementCount` in the summary and each batch assessment.
- **Repository availability** - `pkg_info` reports when a GitHub repository is missing or another project has taken over its address. It shows when GitHits checked the address and last read the repository metadata. JSON adds `github.observedAt`, `github.availability` and `github.availabilityCheckedAt`. An absent availability field means the status is unconfirmed.
- **Bundled library origins** - `pkg_vulns` distinguishes verified Linux distribution builds from origins declared only in an SBOM. Reports identify files and platforms where vendor patches remain unchecked. Verbose output includes file paths, source packages and evidence for distribution fixes. JSON adds `distributionOrigins`, `componentOrigins` in compact gap counts, member counts and `supportingReferences`.

### Changed

- **Vulnerability report layout** - Single reports and each batch target group findings, upgrade guidance and advisory sources together. Titles appear on their own lines. Bundled summaries list every affected advisory ID. Undecided checks list the relevant IDs, with bundled details available through `verbose=true`.
- **Upgrade guidance** - `pkg_vulns` leads with affected advisory counts by severity and explains what a verified upgrade fixes. It flags prereleases and older versions, identifies when no upgrade is confirmed and distinguishes incomplete checks from a clean result. The upgrade review uses the first named version.
- **Findings by severity** - Reports with four or more findings use shorter rows and keep every finding, most severe first. With `include_transitive=true`, reports list every dependency finding and its nearest reported fix or affected range. Compact package warnings and deprecation reasons now show up to 320 characters, with full text in verbose output.
- **Batch and bundled findings** - Each target shows the package's own advisories first, then affected bundled components with severity counts by version. Checks about the entire release come last. Use `verbose=true` for new and undecided advisories in suggested upgrades.
- **Bundled checks** - `pkg_info` and `pkg_vulns` summarize undecided bundled advisories and show when checks are still running. Use `verbose=true` for IDs, reasons, next steps and retry times. JSON adds `componentCoverage` to reports and upgrade candidates, `progress` to coverage gaps and `undecidedAdvisoryIds` to gap details or compact counts. Batch upgrade data includes package checks, candidate versions and remaining, introduced and unresolved advisory IDs.
- **Platform-specific findings** - Reports separate Python wheels when affected advisories or undecided counts differ. An upgrade comparison names the wheel it checked and explains any missing comparisons for other platforms.
- **Advisory sources** - Package and vulnerability reports name the sources checked, those with no records and those GitHits could not check. Verbose output adds source update times.
- **Evidence and caveats** - Verbose reports list files once per bundled library and identify which publishers matched each file. Caveats identify the advisories and platforms they apply to. Verbose JSON adds `sourcePublisher` to bundled matches and package advisory evidence.

### Fixed

- **Repository tags** - File listings and annotated file reads now show the requested tag alongside the commit it resolved to. Follow-up reads stay pinned to the commit.
- **Undecided advisory counts** - Single and batch reports count each undecided advisory once, even when one check covers several advisories or several checks cover the same advisory.
- **Reasons for undecided advisories** - Reports give the reported reason and next step for each undecided advisory. They group checks only when both match. Bundled checks show these details in verbose output.
- **Bundled vulnerabilities in batch results** - `pkg_vulns` with `targets` shows bundled component findings separately from direct findings for each pinned release, along with candidate upgrades and any remaining checks.
- **Unsupported repository hosts** - When GitHits cannot use a repository's host, `list`, `read`, `grep`, `search` and `code_diff` explain why and suggest a public mirror on a supported host or contacting support@githits.com to request support for the host. If a repository URL is malformed, GitHits asks you to check its public HTTPS clone URL.

## [githits 0.48.0] - 2026-12-21

### Added

- **Upgrade reviews** - `githits pkg upgrade-review` and `pkg_upgrade_review` now show how an upgrade changes software bundled with a package, such as OpenSSL. For each component with known advisories, you see the versions on both sides, how many advisories affect the target and how many the upgrade fixes.
- **`pkg_upgrade_review` accepts a `target`** - The MCP tool also takes one package as `target`: either unversioned (for example `npm:zod`) with `from` and `to`, as in `code_diff`, or a range such as `npm:zod@4.3.6..4.4.3`, as in `pkg_changelog`. Agents often used those forms and had their calls rejected. The existing fields and `packages[]` batches are unchanged; mixing forms returns an argument error.
- **Antigravity Marketplace plugin** - `plugins/antigravity/` packages GitHits as a native Antigravity plugin for the Antigravity Marketplace: the hosted MCP server, the four GitHits skills, a logo, suggested prompts and a detail-page README. It passes `agy plugin validate --strict` with no findings, and CI checks that on every change.
- **CLI setup instructions** - Choosing the CLI with supporting skills in `githits init` now also adds a short block that points agents to `githits-code` and `githits-package`, for selected agents that have an instruction file such as `CLAUDE.md`, `AGENTS.md` or `GEMINI.md`. A file that already has a GitHits block, including the MCP block, is left unchanged. `githits init uninstall` removes the block.

### Changed

- **Agent instruction block** - The block that `githits init` writes into agent instruction files now says to use GitHits first for public dependency code and docs, to treat GitHits as the dependency checkout and to keep lookups within the normal workflow. Rerun `githits init` with MCP setup to replace an earlier block.
- **Explicit setup consent in onboarding** - The onboarding skill now waits for an explicit yes in chat before every setup run, even when tools were named earlier, and names each tool, the scope, the MCP server, the skills and the instruction files it will change. A host's own permission prompt no longer counts as that approval.
- **Pinned Pi adapter** - `githits init` installs the Pi MCP adapter at a tested version (`npm:pi-mcp-adapter@7.0.1`) instead of the latest release. `githits uninstall` still removes any installed version. Pi's `pi update` skips pinned packages; GitHits releases update the pin.
- **No install command in MCP update errors** - `UPDATE_REQUIRED` errors from MCP tools no longer include `npm i -g githits@latest`, which does not apply to a hosted server. The CLI still shows its update command.
- **Package skill** - The `githits-package` skill keeps dependency reviews on the proposed change: it checks retained and bundled dependencies, verifies findings against the resolved build, and compares caller behavior before and after an upgrade. Its reference covers version selection, batch lookups, advisory evidence and recovery.
- **CI test reporting** - Retain JUnit results for the Linux and Windows unit suites and native setup comparisons so CI test outcomes can be inspected per job.

### Fixed

- **Claude Code plugin kept during setup** - `githits init` and `githits uninstall` no longer remove the GitHits Claude Code plugin or its marketplace. For user-level setup, unless `--local` is given, an enabled plugin that already provides the hosted GitHits MCP server marks Claude Code as configured: init adds no second server and still installs requested skills and instructions. Sign in to the plugin's server from `/mcp` in Claude Code.
- **Browser sign-in** - GitHits now finds a free port on first sign-in and when the saved port is unavailable. If a port you set with `--port` is unavailable, GitHits stops and explains how to choose another.
- **Changelog and upgrade review output** - The CLI and MCP tools explain why commit-based changelog analysis is pending or unavailable and keep follow-up commands on one line for copying. JSON analysis notices carry the original reason codes, and compact upgrade reviews group releases by reason.
- **Code diff** - Missing-version errors show alternatives once and use package versions instead of commit IDs when available. JSON retains the full refs.
- **Conflicting advisory fixes** - Vulnerability reports explain when GitHub lists the inspected version as fixed but the project's advisory still lists it as affected. The finding stays affected. Package overviews and batches that cannot identify the advisory point to the full report. Unrecognized assessment codes remain available in JSON and no longer appear in text.
- **Severity filters** - Vulnerability reports and upgrade reviews now explain when no findings match the selected severity and how to include lower ratings or unrated findings. An empty filtered result no longer implies that the version or its dependencies are unaffected.
- **Upgrade reviews** - Transitive dependency rows now label the highest severity separately from the total number of affected findings.

## [@githits/mcp 0.48.0] - 2026-12-21

### Added

- **Upgrade reviews** - `githits pkg upgrade-review` and `pkg_upgrade_review` now show how an upgrade changes software bundled with a package, such as OpenSSL. For each component with known advisories, you see the versions on both sides, how many advisories affect the target and how many the upgrade fixes.
- **`pkg_upgrade_review` accepts a `target`** - The MCP tool also takes one package as `target`: either unversioned (for example `npm:zod`) with `from` and `to`, as in `code_diff`, or a range such as `npm:zod@4.3.6..4.4.3`, as in `pkg_changelog`. Agents often used those forms and had their calls rejected. The existing fields and `packages[]` batches are unchanged; mixing forms returns an argument error.

### Changed

- **No install command in MCP update errors** - `UPDATE_REQUIRED` errors from MCP tools no longer include `npm i -g githits@latest`, which does not apply to a hosted server. The CLI still shows its update command.

### Fixed

- **Changelog and upgrade review output** - The CLI and MCP tools explain why commit-based changelog analysis is pending or unavailable and keep follow-up commands on one line for copying. JSON analysis notices carry the original reason codes, and compact upgrade reviews group releases by reason.
- **Code diff** - Missing-version errors show alternatives once and use package versions instead of commit IDs when available. JSON retains the full refs.
- **Conflicting advisory fixes** - Vulnerability reports explain when GitHub lists the inspected version as fixed but the project's advisory still lists it as affected. The finding stays affected. Package overviews and batches that cannot identify the advisory point to the full report. Unrecognized assessment codes remain available in JSON and no longer appear in text.
- **Severity filters** - Vulnerability reports and upgrade reviews now explain when no findings match the selected severity and how to include lower ratings or unrated findings. An empty filtered result no longer implies that the version or its dependencies are unaffected.
- **Upgrade reviews** - Transitive dependency rows now label the highest severity separately from the total number of affected findings.

## [githits 0.47.0] - 2026-12-17

### Added

- **Batch advisory fixes** - Exact-release vulnerability batches show advisory titles and source-reported fixes across branches separately from verified package upgrades.
- **Upstream evidence for vcpkg** - Single and batch vulnerability reports show upstream commit checks, component ranges, source patches and advisory excerpts for comparison with local builds.
- **MCP server instructions and up-front `quick_start`** - GitHits MCP servers now publish short initialize instructions that say when to use GitHits and to load the `githits-mcp` skill or call `quick_start` once. `quick_start` sets `_meta["anthropic/alwaysLoad"]` so Claude Code loads it at session start. `@githits/mcp` exports `MCP_SERVER_INSTRUCTIONS`, and a caller-supplied `instructions` value still replaces the default.
- **Bundled component fixes** - `githits pkg vulns` and `pkg_vulns` show which upstream releases fix selected advisories, how far the check went when no fix was found, and which checks remain incomplete. They also show how many advisories newer package versions fix and any platform requirements. JSON includes candidate comparisons and coverage evidence.
- **Upstream security support** - Package info, vulnerability reports and upgrade reviews show when security support has ended even if the source gives no end date. Compact JSON includes nonempty status observations. Verbose output adds their attribution details.
- **Bundled vulnerability summaries** - `githits pkg vulns` and `pkg_vulns` show package upgrades first, count each advisory once per bundled component version, and highlight the most severe IDs. Use verbose output for file evidence. Both JSON views include every group's file paths.

### Changed

- **BREAKING: compact upgrade reviews** - CLI and MCP now summarize text and JSON by default. Single reviews preview up to two prioritized changes instead of five. For all matching statements and full JSON evidence, use `githits pkg upgrade-review --verbose --json` or call `pkg_upgrade_review` with `format: "json", verbose: true`.
- **Release process** - Maintainers now tag the exact commit that passed Main and dispatch each package publication separately. Merging a release PR no longer publishes packages.
- **Faster upgrade reviews** - Compare up to 30 upgrades in one request. Even verbose reviews retrieve matching changelog statements without fetching each page separately.
- **Shorter MCP tool descriptions** - Evidence tools no longer end with the "Load the GitHits guide once per session first" line. The MCP server instructions and the up-front `quick_start` now carry that rule, so each loaded tool definition is shorter.
- **Benchmark workflow in the MCP guide** - `quick_start` and the `githits-mcp` skill now say to look things up to make a change when implementing, draft early and let errors choose further lookups, read public signatures before implementation source, and stop after two lookups that change nothing. They route unknown declarations to symbol search, recover from empty results with symbol search or `list`, and keep `research` and `get_example` for questions, cross-file behavior and cross-project usage. `search` and `grep` descriptions use the same routing.
- **Combined `githits-code` retrieval workflow** - The code skill now uses one workflow drawn from benchmark-optimized per-agent variants: look things up to make a change, draft early and let errors choose further lookups, read public signatures before implementation source, and stop retrieving when two lookups change nothing.
- **One retrieval workflow for MCP and CLI guidance** - `quick_start` and the `githits-mcp` skill now carry the same retrieval workflow as the `githits-code` skill, rendered with MCP tool names: name the missing fact, request selectors or line ranges directly, batch independent lookups, and fix rejected arguments before reading results.
- **Discover upstream security support** - The MCP descriptions for `pkg_info` and `pkg_upgrade_review` now highlight support dates for individual releases and comparisons across upgrades.
- **Setup review** - `githits init` now lists the tools selected for skills and instructions in one row. The project notice explains that changing the shared GitHits entry affects both Claude Code and Pi.
- **Upgrade evidence** - Single-package reviews flag gaps in advisory coverage early and show examples of advisories that still affect the target, with links to the original publications when available.
- **Upgrade advisory titles** - Compact CLI and MCP upgrade reviews now show a short description of each previewed target advisory when available. JSON includes it in `security.targetExamples[].summary`.

### Fixed

- **BREAKING: advisory lookup JSON** - `githits vulns --json` resolves publisher evidence through `advisoryResult`. Matching project originals move from `githubProjectRecords` into `advisoryResult.advisory.publications.entries`; unmatched or differing observations remain in the former field, so consumers must read both. Folded summaries and withdrawal dates belong to their publication. Verbose publications may use `detailsRef: "advisory"` instead of repeating OSV detail; follow that reference to the existing full source record. An absent publication inventory was not fetched or is referenced, while `[]` means fetched with none reported. Use `results[].status` for overall success: an independent OSV miss or ambiguity can accompany a successful publisher lookup and exit 0. Text now uses bounded source previews; `--verbose --json` retains complete returned evidence. Package evidence, source indexes and earlier-page retention remain intact. This is a pre-1.0 breaking minor change.
- **Sign-in** - Agent setup and `githits auth status` now explain which setting prevented a sign-in check and how to fix it. After setup, you can check your sign-in without repeating installation. GitHits rejects user names and passwords in the MCP URL before contacting the sign-in service.
- **Package license evidence** - Show the identified release expression, publisher links, pinned repository reads and inspection limits in package info JSON and verbose text. Verbose mode also requests archive retrieval metadata and may trigger acquisition of missing NuGet originals.
- **Setup** - Ctrl-C during a hosted sign-in recheck or a Windows sign-in command stops the remaining prompts and keeps your setup. Unfinished sign-ins appear in Next Steps. Suggested login and sign-in check commands now skip npm confirmation.
- **Setup** - `githits init` now explains how to recover from an invalid token, an unavailable keychain, an expired browser link or a sign-in that could not be saved. `githits auth status` also rejects whitespace-only tokens and embedded line breaks without revealing the value.
- **Setup** - `githits init` can set up MCP and CLI skills even when an unused search or source service URL is malformed. Direct CLI requests still check both service URLs.
- **Uninstall** - `githits init uninstall` rejects setup-only flags before making changes. Previously, `--install-agents cursor --yes` could remove GitHits from every configured tool. Invalid init arguments now include `retryable: false` in JSON errors.
- **Setup** - `githits init` no longer counts a failed guidance installation as a failed MCP tool. Setup still reports the guidance error and exits with status 1.
- **Uninstall** - GitHits now checks whether a tool still lists GitHits when its removal command says the entry is already absent. If the entry remains, uninstall explains how to check it and exits nonzero.
- **Uninstall** - GitHits stops before making changes if a selected tool shares its MCP entry with a tool you kept. Project removal also stops in your home folder or when a project entry links to user config, even with `--yes`. Project files that link to your user guidance are kept, so your user files stay intact.
- **Project uninstall** - GitHits skips confirmation when only protected guidance remains, shows which linked files it kept, and reports what it removed without listing unused config paths.
- **Setup sign-in recovery** - Setup explains invalid storage settings without asking you to retry sign-in, clarifies skipped tools and keeps remaining instructions when you interrupt a hosted sign-in check.
- **Upgrade review targets** - When one bundled upgrade candidate fixes advisories and passes the package and platform checks, `githits pkg vulns` and `pkg_vulns` can fill its version into the upgrade-review command. The report still shows how many advisories it fixes.
- **Logout reports incomplete cleanup** - If GitHits cannot clear the active keychain or a local sign-in file, it now exits with an error and explains how to finish signing out. It still tries every storage location.
- **Uninstall** - When GitHits cannot remove guidance, the CLI identifies each affected path once, explains how to fix it and gives a scoped retry command when safe. Results omit absent tools and unchanged guidance.
- **Complete advisory evidence follow-up** - Package vulnerability text now points CLI users to `githits vulns --verbose --json` for complete returned source details, rather than a bounded text preview. Package assessments and MCP source-detail requests are unchanged.
- **Agent evals** - Isolate descriptor runs from shell skill probes, report Codex startup failures on each failing shard, and check MCP discovery in pull requests.
- **Package info JSON** - When GitHits skips the newest release of a package, for example because it is deprecated, `githits pkg info --json` and `pkg_info` now report the security result as `vulnerabilities.affectsSelectedVersion`, for the release in `version`. Before, the result appeared as `vulnerabilities.affectsLatest`, as if the newest release had been checked. Nothing changes when the newest release is the one checked.
- **Setup** - Pressing Ctrl-C as a hosted sign-in check finishes now stops setup from starting another check. Your saved configuration stays in place.

### Security

- **CLI dependency security** - Update the direct `semver` dependency to 7.8.6 to fix GHSA-rfgr-cjwv-66j6, a regular-expression denial of service in range parsing. Commands and APIs are unchanged.

## [@githits/mcp 0.47.0] - 2026-12-17

### Added

- **Batch advisory fixes** - Exact-release vulnerability batches show advisory titles and source-reported fixes across branches separately from verified package upgrades.
- **Upstream evidence for vcpkg** - Single and batch vulnerability reports show upstream commit checks, component ranges, source patches and advisory excerpts for comparison with local builds.
- **MCP server instructions and up-front `quick_start`** - GitHits MCP servers now publish short initialize instructions that say when to use GitHits and to load the `githits-mcp` skill or call `quick_start` once. `quick_start` sets `_meta["anthropic/alwaysLoad"]` so Claude Code loads it at session start. `@githits/mcp` exports `MCP_SERVER_INSTRUCTIONS`, and a caller-supplied `instructions` value still replaces the default.
- **Bundled component fixes** - `githits pkg vulns` and `pkg_vulns` show which upstream releases fix selected advisories, how far the check went when no fix was found, and which checks remain incomplete. They also show how many advisories newer package versions fix and any platform requirements. JSON includes candidate comparisons and coverage evidence.
- **Upstream security support** - Package info, vulnerability reports and upgrade reviews show when security support has ended even if the source gives no end date. Compact JSON includes nonempty status observations. Verbose output adds their attribution details.
- **Bundled vulnerability summaries** - `githits pkg vulns` and `pkg_vulns` show package upgrades first, count each advisory once per bundled component version, and highlight the most severe IDs. Use verbose output for file evidence. Both JSON views include every group's file paths.

### Changed

- **BREAKING: compact upgrade reviews** - CLI and MCP now summarize text and JSON by default. Single reviews preview up to two prioritized changes instead of five. For all matching statements and full JSON evidence, use `githits pkg upgrade-review --verbose --json` or call `pkg_upgrade_review` with `format: "json", verbose: true`.
- **Faster upgrade reviews** - Compare up to 30 upgrades in one request. Even verbose reviews retrieve matching changelog statements without fetching each page separately.
- **Shorter MCP tool descriptions** - Evidence tools no longer end with the "Load the GitHits guide once per session first" line. The MCP server instructions and the up-front `quick_start` now carry that rule, so each loaded tool definition is shorter.
- **Benchmark workflow in the MCP guide** - `quick_start` and the `githits-mcp` skill now say to look things up to make a change when implementing, draft early and let errors choose further lookups, read public signatures before implementation source, and stop after two lookups that change nothing. They route unknown declarations to symbol search, recover from empty results with symbol search or `list`, and keep `research` and `get_example` for questions, cross-file behavior and cross-project usage. `search` and `grep` descriptions use the same routing.
- **One retrieval workflow for MCP and CLI guidance** - `quick_start` and the `githits-mcp` skill now carry the same retrieval workflow as the `githits-code` skill, rendered with MCP tool names: name the missing fact, request selectors or line ranges directly, batch independent lookups, and fix rejected arguments before reading results.
- **Discover upstream security support** - The MCP descriptions for `pkg_info` and `pkg_upgrade_review` now highlight support dates for individual releases and comparisons across upgrades.
- **Upgrade evidence** - Single-package reviews flag gaps in advisory coverage early and show examples of advisories that still affect the target, with links to the original publications when available.
- **Upgrade advisory titles** - Compact CLI and MCP upgrade reviews now show a short description of each previewed target advisory when available. JSON includes it in `security.targetExamples[].summary`.

### Fixed

- **Package license evidence** - Show the identified release expression, publisher links, pinned repository reads and inspection limits in package info JSON and verbose text. Verbose mode also requests archive retrieval metadata and may trigger acquisition of missing NuGet originals.
- **Upgrade review targets** - When one bundled upgrade candidate fixes advisories and passes the package and platform checks, `githits pkg vulns` and `pkg_vulns` can fill its version into the upgrade-review command. The report still shows how many advisories it fixes.
- **Complete advisory evidence follow-up** - Package vulnerability text now points CLI users to `githits vulns --verbose --json` for complete returned source details, rather than a bounded text preview. Package assessments and MCP source-detail requests are unchanged.
- **Package info JSON** - When GitHits skips the newest release of a package, for example because it is deprecated, `githits pkg info --json` and `pkg_info` now report the security result as `vulnerabilities.affectsSelectedVersion`, for the release in `version`. Before, the result appeared as `vulnerabilities.affectsLatest`, as if the newest release had been checked. Nothing changes when the newest release is the one checked.

## [githits 0.46.0] - 2026-12-15

### Added

- **Batch vulnerability checks** - Pass 2 to 30 exact releases together, for example `githits pkg vulns npm:express@4.18.2 npm:lodash@4.17.21`. Only `--verbose` and `--json` apply. Failed lookups set exit status 1 and retain the other results. Direct checks preserve order, duplicates and coverage gaps. Each position costs one lookup.
- **Package vulnerability reports** - Show registry warnings and upstream security support for each selected release in single and batch reports, including end-of-life warnings when no advisories match. Preserve support evidence in JSON and distinguish registry withdrawal from an ordinary missing package.
- **Package info and upgrade reviews** - Package info shows when upstream security support ends for the selected release and cites the source. Upgrade reviews warn when support has ended for either release. Use verbose or JSON output to compare available dates.

### Changed

- **Agent guidance** - The CLI and MCP guides explain when to batch exact versions and when to check each release separately.

### Fixed

- **Sign-in failures** - Errors identify the sign-in service when it times out or cannot be reached. Package tools return retryable `TIMEOUT` and `NETWORK` errors, with `details.timeoutMs` for local deadlines. Malformed refresh responses after a rejected token return `PROTOCOL_ERROR` with support guidance in `details.action`.
- **Configuration errors** - Invalid proxy and service URLs return `INVALID_ARGUMENT`. Research preserves the requested JSON error format when progress setup fails.
- **Research** - Timeouts explain that a request may still use credits and identify any IDs to include when contacting support. Access denials explain how to check project access and personal terms.
- **Unsaved sign-ins** - When a refreshed sign-in cannot be saved, `settings terms accept --json` reports `token_refreshed: false` with the cause and sign-in guidance. Local MCP logs a `githits.auth` warning independently of keychain wait progress. On MCP 2026-07-28, clients must request logs to receive either notice as a log.
- **Sign-in recovery** - The CLI validates arguments and session IDs before starting sign-in or refreshing credentials. It replaces an unusable callback only after sign-in succeeds. Missing saved client details return `AUTH_REQUIRED` with recovery instructions. Help and diagnostics use plain language.
- **Setup detection** - Guided setup leaves disabled or unreadable tools unchecked and explains recovery. Explicit selection and `--yes` still report failures. Claude Code detection recognizes comments and disabled servers. Claude Desktop gets a manual directory step. Unknown init actions return structured JSON errors.
- **Configuration edits** - Setup and uninstall preserve unrelated JSON, JSONC and Hermes YAML settings, formatting, comments and line endings. Codex cleanup keeps comments on other inline TOML servers. Hermes writes valid compact entries.
- **Pi setup** - Adapter installation preserves hosted connections unless local setup is requested. User checks distinguish project packages. Incomplete checks no longer imply installation or removal succeeded. Uninstall leaves an unchecked adapter alone and explains recovery. Open a new agent session after changes.
- **Sign-in after staged setup** - `init --install-agents` keeps sign-in steps for working hosted connections when another tool fails. It checks GitHits CLI sign-in only for usable local MCP changes, explains invalid token overrides and recommends `login --force` if a refreshed session could not be saved. Claude Desktop setup shows the required directory action without claiming installation succeeded.
- **MCP setup** - When only the server name's capitalization differs from the expected hosted entry, setup repairs the name in your configuration file and keeps the hosted connection. Codex and Amazon Q replace a differently capitalized local setup entry instead of adding a second server. Setup tells you which duplicate entries to resolve before writing and shows the actual server name for each host.
- **Setup and removal checks** - When GitHits cannot check an agent, it names the command or file to check and shows how to retry. Staged setup distinguishes a failed installation from a change it could not confirm.
- **Agent setup commands** - Make the Amazon Q setup command safe to paste by passing each launch argument separately. Report an already absent Codex MCP server as unchanged during uninstall.
- **Agent setup** - Setup and uninstall preserve permissions on agent configuration and instruction files and leave broken links and invalid UTF-8 untouched. Setup explains how to repair the file and retry.
- **Agent guidance** - Setup and uninstall preserve unrelated Markdown, line endings and shared skills. Setup keeps skill links intact and explains how to repair a missing target. Uninstall keeps linked instruction files usable and removes selected skill links without deleting the linked copy.
- **Setup detection** - Wrap the list of undetected tools to the terminal width and ask for confirmation when only one tool needs setup.
- **Research** - Pressing Ctrl-C after submitting a question now warns that the request may still use credits and shows available IDs for support. The CLI still exits with status 130. JSON now reports `CANCELLED` with `retryable: false` for an interrupted pending answer.
- **Token refresh errors** - `githits auth token` now reports OAuth outages and rate limits with retry guidance instead of asking you to sign in again.
- **Authentication** - When `auth status` or `auth token` clears a rejected session, `doctor` can explain why.
- **Doctor** - Explain why a keychain session was cleared even if an old file token remains. Recommendations wrap to the terminal width and keep commands together.
- **Keychain cleanup** - Linux file-mode logout warns when duplicate credentials need manual removal. On Windows, sign-in stops if it cannot locate old credential chunks before a timeout, keeping them reachable for logout.
- **Sign-in diagnostics** - If GitHits returns an incomplete sign-in response, the CLI now explains when to contact support. An invalid `GITHITS_ENV` tells you how to fix the setting without suggesting another login.
- **Local MCP** - Discover tools and read `quick_start` even with invalid proxy or service URL settings. The affected tool reports the configuration error when it needs the network.
- **Interactive prompts** - Ctrl-C exits with shell status 130 without a stack trace. Declining a confirmation or pressing Ctrl-D still exits successfully.
- **Interactive confirmation** - Ctrl-D declines Terms acceptance and cancels interactive setup without a Node warning or configuration changes.
- **CLI progress** - Keep progress animations on one terminal row, including when a Research label contains wide characters or the pane resizes.
- **Startup errors** - Timeout messages wrap to the stderr width. CLI debug mode includes stack traces in text output while JSON remains machine-readable.
- **TypeScript version import** - NodeNext projects can import `version` from `githits` without JSON module errors.

### Security

- **Configuration privacy** - Keep configuration snippets and rejected storage values out of GitHits error messages. Setup, uninstall and GitHits settings errors show the file and available syntax locations without quoting its contents. An unreadable settings file no longer silently selects a different sign-in store.

## [@githits/mcp 0.46.0] - 2026-12-15

### Added

- **Batch vulnerability checks** - Pass 1 to 30 exact releases in `pkg_vulns` with `targets`. Only `verbose` and `format` apply. Use `target` for filters, details or transitive checks. Custom service providers can implement `packageVulnerabilitiesBatch` to enable batches. Direct checks preserve order, duplicates and coverage gaps. Each position costs one lookup.
- **Package vulnerability reports** - Show registry warnings and upstream security support for each selected release in single and batch reports, including end-of-life warnings when no advisories match. Preserve support evidence in JSON and distinguish registry withdrawal from an ordinary missing package.
- **Package info and upgrade reviews** - Package info shows when upstream security support ends for the selected release and cites the source. Upgrade reviews warn when support has ended for either release. Use verbose or JSON output to compare available dates.
- **Client types** - `@githits/mcp/client` exports `ReportLifecycle`, `UpstreamSupport`, `VulnerabilityBatchParams`, `VulnerabilityBatchItem` and `VulnerabilityBatchAssessment`.

### Changed

- **Agent guidance** - The CLI and MCP guides explain when to batch exact versions and when to check each release separately.

### Fixed

- **Sign-in failures** - Errors identify the sign-in service when it times out or cannot be reached. Package tools return retryable `TIMEOUT` and `NETWORK` errors, with `details.timeoutMs` for local deadlines. Malformed refresh responses after a rejected token return `PROTOCOL_ERROR` with support guidance in `details.action`.
- **Configuration errors** - Invalid proxy and service URLs return `INVALID_ARGUMENT`. Research preserves the requested JSON error format when progress setup fails.
- **Research** - Timeouts explain that a request may still use credits and identify any IDs to include when contacting support. Access denials explain how to check project access and personal terms.
- **Unsaved sign-ins** - Local MCP can log a `githits.auth` warning independently of keychain wait progress. On MCP 2026-07-28, clients must request logs to receive these notices.

## [githits 0.45.0] - 2026-12-14

### Added

- **Guided MCP sign-in** - Interactive init checks supported hosts and offers to run each missing sign-in command with explicit confirmation, retaining instructions for unresolved connections.
- **Kernel.org repositories** - Search, list, read and compare indexed code using exact HTTPS origins such as `https://git.kernel.org/pub/scm/git/git.git`. Append `@ref` to select a revision and reuse returned commit pointers for reads.
- **Choose remote or local MCP setup during init** - Interactive setup defaults to hosted remote MCP with the `githits-mcp` skill and verified host guidance; `--remote` and `--local` select explicit profiles, with local-first setup as an alternative. Fresh staged installs without a selector default to local-first, while no-selector reruns preserve the existing canonical transport. Claude Desktop receives a manual directory handoff, and remote authentication stays with the host.

### Changed

- **Breaking vulnerability JSON change** - Default JSON groups bundled advisory IDs by score, links regular advisories individually and omits empty `related` results. Use `--verbose --json` for individual bundled matches, full range and publication evidence, and coverage guidance. Reports across registries now separate component severity and unresolved checks from regular findings. The backend must support the new evidence fields.
- **Release advisory evidence** - Package overviews and vulnerability reports show which advisory sources were checked and flag refresh issues even when no advisory matches. Verbose output adds per-source refresh times when available. Compact reports retain recovery steps and distinguish exclusive range bounds from reported fixes. The CLI can show an exact GitHub project advisory when OSV has no entry.
- **Direct vulnerability evidence** - Version checks cite excluded advisories when available, distinguish advisory edits from feed freshness, and separate source-reported fixes from range bounds and unverified upgrade candidates in text and JSON.
- **Make setup sign-in steps easier to scan** - Hosted MCP next steps group authentication actions under tool headings and link to the setup troubleshooting guide. Verification commands move out of the completion block; structured agent instructions retain them.
- **Choose a connection, then supporting guidance** - Init defaults to remote MCP and offers local MCP or direct CLI use. MCP setup separately offers recommended skills and instructions or MCP only. Selectors wrap at word boundaries in narrow terminals. Direct CLI setup installs the code/package skills with their reference files, checks sign-in even on unchanged reruns, and keeps existing MCP settings.

### Fixed

- **Bundled advisory checks** - Compact CLI and MCP reports group matching unresolved Git checks by cause, recovery step and retry minute. Compact text rounds retries up to the next minute when needed. Verbose text and JSON keep exact times.
- **Upgrade review guidance** - When a vulnerability report has one candidate fix version, `pkg vulns` and `pkg_vulns` now fill it into the suggested upgrade review.
- **Paid MCP requests** - Reject blank Example queries, languages, Research questions and targets before starting a paid request. Omit optional fields to request inference.
- **Interrupted Research** - CLI and MCP errors now direct you to Agent sessions to check for a saved answer before resubmitting and retain the known thread ID on interrupted follow-ups.
- **Setup recovery** - Interactive init leaves disabled MCP entries unchecked, shows where to fix them, and wraps setup instructions for narrow terminals. Noninteractive project setup keeps staged commands scoped to the project.
- **Auth status after a refresh** - `githits auth status` reports a just-refreshed sign-in without reading the credential store again, so a keychain that stalls after the refresh no longer makes the command fail.
- **Rotated sign-in credentials** - After the server accepts a token refresh, the CLI saves the new credentials even when the keychain stalls or cannot be read, so a slow keychain no longer signs you out. If the new credentials cannot be saved, the current command still completes and the CLI says once that you need to sign in again. A keychain write or delete that waits on a system prompt now shows the waiting notice. When sharing stored credentials across CLI installations, use GitHits 0.6.4 or later on each.
- **CLI sign-in guidance** - The environment line in local sign-in guidance identifies the development preset and reserves the custom label for MCP URL overrides. The TypeScript CLI also redacts sensitive URL components in sign-in guidance and `githits auth status`.
- **OAuth and Settings failures** - Report timeouts, connection failures, throttling and rejected settings with actionable error codes and retry guidance.
- **CLI errors** - The TypeScript CLI now uses the parsed `--json` flag for errors after argument parsing, so a literal `--json` operand stays in text mode.
- **Search and list** - Highlight whole Unicode characters in search titles, identify code candidates and keep inspection paths paired with their line ranges. MCP text offers the same bounded read as JSON and shows how to read the rest of the selection. Pending lists use a single supplied indexing estimate for timing and wait guidance when no aggregate entries are available.
- **Fix Amazon Q MCP removal** - Uninstall passes the required `--name githits` argument to Amazon Q's native removal command.
- **OAuth retry delays** - Code navigation and package tools preserve rate limits and retry delays when refreshing credentials. Hosted MCP needs a package update and deployment.
- **Claude sign-in detection** - Recognize the current Claude Code connected-status checkmark so init skips sign-in for an already authenticated connection.
- **Preserve linked agent configuration** - MCP config and instruction setup/removal update the existing symlink target, retaining dotfile-managed links and unrelated settings. Uninstall clears an otherwise empty instruction target while retaining its user-managed link. Credential write behavior is unchanged.
- **Keep setup recovery actionable** - Interactive partial failures retain sign-in steps for successfully configured and unchanged hosted agents, including mixed Claude Desktop directory reruns, return a nonzero exit status, and identify known configuration files to repair without exposing their contents.
- **Keep init focused on the tools you choose** - Next steps follow the selected tools, option help is concise, and tool names no longer carry opaque MCP/transport suffixes. Cursor instructions use Customize > MCPs and the current `agent mcp` commands.
- **Keychain read deadline** - Local CLI and stdio MCP share concurrent reads of the same credential, show a delayed keychain waiting notice, and report a timeout with recovery guidance. MCP sends the notice as progress or a protocol log and preserves the `KEYCHAIN_TIMEOUT` error code.
- **Keychain timeout recovery** - File-mode logout completes when a read from the inactive keychain times out and local files are removed. A keychain read deadline during refresh or credential cleanup remains visible and gives unlock or approval guidance. An automatic sign-in that hits a keychain deadline while saving credentials reports a retryable timeout and explains how to retry sign-in.
- **Linux file-mode logout** - Clear plaintext credentials and report any inactive keychain credentials that need an unlock or confirmation before removal.
- **MCP keychain notices** - Informational keychain logs respect the client logging threshold, and progress notices continue to reach requests with a progress token.
- **MCP setup examples** - Interactive `githits mcp` now shows hosted Cursor setup, the correct VS Code `servers` key, and local `npx` commands for Claude Code and VS Code. It links to migration, sign-in and SSH troubleshooting.
- **Package advisory guidance** - Scheduled retries include the UTC date. Zig package overviews retain advisory counts and omit the unsupported report action.
- **Example and Research** - The CLI rejects an example query, `--lang` value or Research target if it is blank before sign-in or submission. Omit the language or target to let GitHits infer it.
- **Example and Research recovery** - Check for saved results after uncertain submissions. Research allows 250 seconds per request.
- **Preserve Codex configuration annotations** - User and project TOML setup/removal edits only GitHits server entries, preserving surrounding comments, formatting, line endings, and unrelated settings instead of rewriting the entire file.
- **Respect disabled MCP configuration during init** - Config-file checks now report disabled GitHits entries before setup instead of silently replacing and re-enabling them. Malformed or unreadable configuration also blocks automatic MCP mutation.
- **Search recovery** - Search and search status now distinguish indexed refs from suggested refs that may still need indexing.
- **Settings sign-in** - The CLI rejects invalid Accounts URLs before browser sign-in. Settings and doctor use the same normalized base and flag invalid overrides without displaying them.
- **Settings JSON** - Automatic sign-in failures now return a JSON error when `--json` appears before the Settings subcommand.
- **Advisory coverage guidance** - Compact vulnerability reports show the backend's explanation and next step for unresolved checks without an established summary. Each advisory has one entry, and report-wide notices follow the advisory checks. Scheduled retries show a UTC time.

## [@githits/mcp 0.45.0] - 2026-12-14

### Added

- **Kernel.org repositories** - Search, list, read and compare indexed code using exact HTTPS origins such as `https://git.kernel.org/pub/scm/git/git.git`. Append `@ref` to select a revision and reuse returned commit pointers for reads.

### Changed

- **Breaking vulnerability JSON change** - Default JSON groups bundled advisory IDs by score, links regular advisories individually and omits empty `related` results. Use `verbose: true` with `format: "json"` for individual bundled matches, full range and publication evidence, and coverage guidance. Reports across registries now separate component severity and unresolved checks from regular findings. The backend must support the new evidence fields.
- **Release advisory evidence** - Package overviews and vulnerability reports show which advisory sources were checked and flag refresh issues even when no advisory matches. Verbose output adds per-source refresh times when available. Compact reports retain recovery steps and distinguish exclusive range bounds from reported fixes.
- **Direct vulnerability evidence** - Version checks cite excluded advisories when available, distinguish advisory edits from feed freshness, and separate source-reported fixes from range bounds and unverified upgrade candidates in text and JSON.

### Fixed

- **Bundled advisory checks** - Compact CLI and MCP reports group matching unresolved Git checks by cause, recovery step and retry minute. Compact text rounds retries up to the next minute when needed. Verbose text and JSON keep exact times.
- **Upgrade review guidance** - When a vulnerability report has one candidate fix version, `pkg vulns` and `pkg_vulns` now fill it into the suggested upgrade review.
- **Paid MCP requests** - Reject blank Example queries, languages, Research questions and targets before starting a paid request. Omit optional fields to request inference.
- **Interrupted Research** - CLI and MCP errors now direct you to Agent sessions to check for a saved answer before resubmitting and retain the known thread ID on interrupted follow-ups.
- **Search and list** - Highlight whole Unicode characters in search titles, identify code candidates and keep inspection paths paired with their line ranges. MCP text offers the same bounded read as JSON and shows how to read the rest of the selection. Pending lists use a single supplied indexing estimate for timing and wait guidance when no aggregate entries are available.
- **OAuth retry delays** - Code navigation and package tools preserve rate limits and retry delays when refreshing credentials. Hosted MCP needs a package update and deployment.
- **Keychain read deadline** - MCP preserves the `KEYCHAIN_TIMEOUT` code and delivers waiting notices from local credential providers as progress or protocol logs.
- **MCP keychain notices** - Informational keychain logs respect the client logging threshold, and progress notices continue to reach requests with a progress token.
- **Package advisory guidance** - Scheduled retries include the UTC date. Zig package overviews retain advisory counts and omit the unsupported report action.
- **Example and Research recovery** - Check for saved results after uncertain submissions. Research allows 250 seconds per request. Injected example services can supply an app URL through `GitHitsRequestTimeoutError`. Hosted behavior requires a package update and deployment.
- **Search recovery** - Search and search status now distinguish indexed refs from suggested refs that may still need indexing.
- **Advisory coverage guidance** - Compact vulnerability reports show the backend's explanation and next step for unresolved checks without an established summary. Each advisory has one entry, and report-wide notices follow the advisory checks. Scheduled retries show a UTC time.

## [githits 0.44.0] - 2026-12-11

### Added

- **Bundled advisory evidence** - npm vulnerability reports show potentially applicable advisories in unrated groups by shipped component, version, and platform, with regular package findings counted separately. Verbose and JSON reports include per-advisory executable evidence and verified fixes when available. npm reports require the grouped backend schema.
- **HTTP request diagnostics** - Report method, path, status, duration, and response bytes for successful and failed transport requests with `GITHITS_DEBUG=http-request`.
- **Batch package overviews** - Inspect up to 30 package targets with repeatable `githits pkg info --package` or MCP `pkg_info` `targets`. Each target can select its own release. Results preserve input order, duplicates and per-target errors.
- **Local Claude eval comparisons** - Maintainers can export normalized Claude CLI skills runs to Braintrust and compare candidate runs against a verified matching Claude baseline.

### Changed

- **Breaking grep and list wait limit** - The CLI `--wait` and MCP `wait_timeout_ms` accept up to 210000 ms. Update calls that previously requested a longer wait.
- **Breaking package info JSON change** - Both single-target and batch calls return an ordered `results` array. Read `results[0].info` for the previous flat single-target overview. Lookup failures now occupy their target's result entry. Batch text shows the registry latest and reports specific advisory coverage gaps.
- **Longer indexing waits** - The TypeScript CLI and MCP accept up to 210000 ms for read, search, and search status. The legacy CLI code read, files, and grep commands also accept 210000 ms. Defaults remain at 30000 ms.

### Fixed

- **Auth configuration type checks** - GitHits rejects a non-table `auth` value, and Doctor reports incorrectly typed `auth` and `auth.storage` values as invalid in text and JSON.
- **Automatic sign-in for code diff** - `githits code diff` now offers browser sign-in in an interactive terminal and runs the comparison after sign-in.
- **Automatic sign-in for grep** - `githits grep` now offers browser sign-in in an interactive terminal and runs the search after sign-in.
- **Consistent keychain sign-in reads** - Local CLI and MCP credential reads now wait for a concurrent refresh or logout, so they read a complete set of Windows credential chunks and avoid stale session metadata. Read-only keychain access still works on macOS and Linux when a sandbox denies the lock.
- **MCP guide target examples** - Use uppercase placeholders so package and repository target examples remain readable when Claude loads the served GitHits skill.
- **Example timeout recovery** - Show a retryable timeout when OAuth refresh reaches its deadline or the token endpoint returns HTTP 504. Reserve Agent sessions guidance for timeouts from the example request itself.
- **Saved example identity and timeouts** - Use the saved footer's solution ID. After a timeout, the CLI points to Agent sessions in the selected web app and tells users to allow 5-10 minutes for the example to appear. MCP tells agents to avoid automatic resubmission and ask the user to check Agent sessions.
- **Grep recovery hints** - Show the reason for each unavailable target on its own line in CLI errors.
- **Retry a sign-in that could not be saved** - If browser sign-in succeeds but the CLI cannot save credentials, the CLI tells you to run `githits login --force` once credential storage is writable.
- **MCP validation argument names** - Read directory-path and list file-filter errors now name the arguments accepted by the tools.
- **Update checks keep both cache records** - The CLI checks the installed version once per invocation when a refresh is due and retains the latest npm version for future update notices.
- **OAuth discovery URL** - Browser sign-in and token refresh now use the configured MCP path without sending its query or fragment to the OAuth metadata endpoint.
- **Readable package vulnerability rows** - Mark withdrawn advisories in CLI and MCP text without relying on color, and wrap long compact summaries to the available width.
- **Package overview terminal output** - Strip terminal control sequences from publisher metadata rendered by `pkg info` and `pkg_info` text while preserving the original values in JSON.
- **Preserve sessions through OAuth callback and exchange failures** - A failed callback or transient OAuth exchange failure during `githits login --force` preserves the stored client registration. Rejected-client cleanup preserves a newer session saved by another sign-in.
- **Resolver text** - Wrap descriptions, warnings, and guidance for the caller's width. Keep citations, targets, and continuation commands intact.
  Preserve spaces between words split across source lines in MCP descriptions.
- **Search warns when repository tags differ** - A stale snapshot served from `1.0` while `v1.0` indexes now shows both tags and a freshness warning. Package version aliases still compare as before.
- **Settings sign-in guidance** - When GitHits rejects the account credential, terminal output explains how to sign in again and JSON reports `AUTH_REQUIRED` with `authSource: server`.
- **Account settings** - Report invalid setting values and missing Terms of Service confirmation before checking authentication or connecting to the Accounts API. Treat account redirects as failed requests.
- **Local request sessions** - Tool API and progress relay requests from the CLI and stdio MCP share a session ID across shells in one macOS or Linux terminal. Codex calls group by thread, and Windows Terminal uses its session marker. Automatically chosen IDs may change on upgrade. Set `GITHITS_SESSION_ID` to choose a stable label.
- **Show open advisories in compact upgrade reviews** - Batch text shows the highest-priority confirmed target advisory IDs and severity, the omitted count, and assessment gaps. TypeScript CLI and MCP text include original advisory links when available.
- **Upgrade review validation** - Name the CLI argument that contains an invalid version and report an unsupported MCP registry once.
- **Validate upgrade review target arguments** - The CLI accepts matching package-qualified `--to` values and reports mismatches locally. Structured MCP version fields give an argument error for package coordinates and ranges.

### Security

- **Doctor redacts credential-bearing input** - Text and JSON diagnostics omit credentials in service URL overrides, file contents quoted by parse errors, and unexpected auth metadata fields. Invalid service URL overrides are identified by their environment variable names.
- **Patch the CLI HTTP client** - Published `githits` now depends on undici 7.30.4, fixing TLS servername reuse on cross-origin redirects, dropped proxy TLS options, redirect cache poisoning, cache memory exhaustion, and related request and cache faults (CVE-2026-141996, CVE-2026-141997, CVE-2026-139849, CVE-2026-133890, CVE-2026-137980, CVE-2026-139829, CVE-2026-137987, CVE-2026-139839, CVE-2026-129981, CVE-2026-139823, CVE-2026-135194, CVE-2026-132045, and CVE-2026-144348).

## [@githits/mcp 0.44.0] - 2026-12-11

Hosted MCP users receive these changes after the hosted service adopts and deploys this version.

### Added

- **Bundled advisory evidence** - npm vulnerability reports show potentially applicable advisories in unrated groups by shipped component, version, and platform, with regular package findings counted separately. Verbose and JSON reports include per-advisory executable evidence and verified fixes when available. npm reports require the grouped backend schema.
- **Grep smoke subset** - An `expectedTools` subset containing `grep` now runs live grep and allows absent `pathWarnings`. Read replay runs when the subset includes `read`, and the default full suite still requires path warnings.
- **HTTP request diagnostics** - Hosts can inject `ServiceDiagnostics` and enable the `http-request` area to report method, path, status, duration, and response bytes for successful and failed transport requests.
- **Partial MCP smoke catalogs** - Allow callers of `runMcpSmoke` to validate an expected tool subset, including package info with optional assessment completeness. The default suite retains the full catalog checks.
- **Batch package overviews** - Inspect up to 30 package targets with repeatable `githits pkg info --package` or MCP `pkg_info` `targets`. Each target can select its own release. Results preserve input order, duplicates and per-target errors.

### Changed

- **Breaking grep and list wait limit** - The CLI `--wait` and MCP `wait_timeout_ms` accept up to 210000 ms. Update calls that previously requested a longer wait.
- **Breaking package info JSON change** - Both single-target and batch calls return an ordered `results` array. Read `results[0].info` for the previous flat single-target overview. Lookup failures now occupy their target's result entry. Batch text shows the registry latest and reports specific advisory coverage gaps.
- **Longer indexing waits** - The TypeScript CLI and MCP accept up to 210000 ms for read, search, and search status. The legacy CLI code read, files, and grep commands also accept 210000 ms. Defaults remain at 30000 ms.

### Fixed

- **MCP guide target examples** - Use uppercase placeholders so package and repository target examples remain readable when Claude loads the served GitHits skill.
- **Example timeout recovery** - Show a retryable timeout when OAuth refresh reaches its deadline or the token endpoint returns HTTP 504. Reserve Agent sessions guidance for timeouts from the example request itself.
- **Saved example identity and timeouts** - Use the saved footer's solution ID. After a timeout, the CLI points to Agent sessions in the selected web app and tells users to allow 5-10 minutes for the example to appear. MCP tells agents to avoid automatic resubmission and ask the user to check Agent sessions.
- **MCP validation argument names** - Read directory-path and list file-filter errors now name the arguments accepted by the tools.
- **Readable package vulnerability rows** - Mark withdrawn advisories in CLI and MCP text without relying on color, and wrap long compact summaries to the available width.
- **Package overview terminal output** - Strip terminal control sequences from publisher metadata rendered by `pkg info` and `pkg_info` text while preserving the original values in JSON.
- **Resolver text** - Wrap descriptions, warnings, and guidance for the caller's width. Keep citations, targets, and continuation commands intact.
  Preserve spaces between words split across source lines in MCP descriptions.
- **Search warns when repository tags differ** - A stale snapshot served from `1.0` while `v1.0` indexes now shows both tags and a freshness warning. Package version aliases still compare as before.
- **Show open advisories in compact upgrade reviews** - Batch text shows the highest-priority confirmed target advisory IDs and severity, the omitted count, and assessment gaps. TypeScript CLI and MCP text include original advisory links when available.
- **Upgrade review validation** - Name the CLI argument that contains an invalid version and report an unsupported MCP registry once.
- **Validate upgrade review target arguments** - The CLI accepts matching package-qualified `--to` values and reports mismatches locally. Structured MCP version fields give an argument error for package coordinates and ranges.

## [githits 0.43.0] - 2026-12-07

### Added

- **Version-aware package overview** - `githits pkg info` accepts an exact release or numeric prefix. It reports selected-release facts, the observed registry latest, and package-wide advisory history separately. Custom backends must provide the version-aware `packageInfo` schema.
- **Skills over MCP** - Compatible local MCP clients can discover and load the bundled `githits-mcp` skill over MCP protocol `2026-07-28`.

### Fixed

- **Advisory publication links** - `pkg vulns` and `pkg upgrade-review` link displayed direct and transitive findings to their original publications when available. Text lists each URL once, and JSON retains source attribution per finding. Custom backends must support the `advisoryPublications` projection.

## [@githits/mcp 0.43.0] - 2026-12-07

Hosted MCP users receive these changes after the hosted service adopts and deploys this version. Hosted skill discovery also requires the service to register the catalog.

### Added

- **Version-aware package overview** - `pkg_info` accepts an exact release or numeric prefix in `target`. It reports selected-release facts, the observed registry latest, and package-wide advisory history separately. Custom backends must provide the version-aware `packageInfo` schema.
- **MCP skill catalog** - Embedders can use `loadGitHitsSkill()` to register the bundled GitHits guide for discovery by compatible clients over MCP protocol `2026-07-28`.

### Fixed

- **Advisory publication links** - `pkg_vulns` and `pkg_upgrade_review` link displayed direct and transitive findings to their original publications when available. Text lists each URL once, and JSON retains source attribution per finding. Custom backends must support the `advisoryPublications` projection.

## [githits 0.42.0] - 2026-12-03

### Added

- **MCP protocol 2026-07-28** - The local CLI serves both legacy and modern MCP clients through the existing stdio command.
- **vcpkg port vulnerability reports** - `githits pkg vulns` accepts exact port revisions such as `vcpkg:openssl@3.6.1#2` and discloses partial advisory coverage. Advisory-by-ID JSON recognizes mapped vcpkg ports as eligible for direct installed-version checks.
- **Verified vcpkg source fixes** - Related advisories in `githits pkg vulns` show the exact port release whose source contains the upstream fix when verified. Verbose and JSON output include the source and fix commits. Package applicability remains unproved for these Related advisories.
- **Cross-platform CLI guidance evaluation** - Add a manual Linux and macOS comparison mode with pinned agent settings, immutable baseline and candidate revisions, separate CLI artifacts, and unchanged neutral workload prompts.
- **MCP protocol evaluation** - Repository maintainers can select legacy or modern wire mode for local Claude Code and Codex workloads with `agent:e2e --mcp-protocol`. Runs record the observed revision and fail if it does not match the requested mode.

### Changed

- **Focused agent guidance** - The CLI code skill prioritizes targeted lookups, known symbols, bounded reads, and parallel calls. Installed guidance covers public dependencies, including locally installed packages, and directs workspace or modified code to local tools.
- **Claude Code session grouping** - Local CLI and stdio MCP requests use a hash of the Claude Code conversation ID when available. `GITHITS_SESSION_ID` remains the explicit override.
- **Combined package overview security** - `githits pkg info` includes package-attributed repository findings in selected-release counts and preserves uncertainty. Use `advisoryHistory.recent` for native advisory history in JSON. The deprecated alias `vulnerabilities.recent` remains available when the selected security result is available. When selected security is unavailable, the response omits `vulnerabilities` and still reports available native history. A recoverable security rate limit appears as `securityError` in JSON. The CLI exits nonzero and preserves available package metadata. Custom backends must provide the combined `packageInfo` schema and effective package assessment.

### Fixed

- **Prompt request cancellation during authentication** - Canceled MCP requests stop waiting for token lookup or refresh while shared refresh work continues.
- **Prompt HTTP cancellation** - Cancelled MCP tool calls stop waiting for a stalled HTTP request or response body.
- **Release completed HTTP deadlines** - GitHits service requests clear their deadline when response consumption finishes, freeing request context promptly while retaining cancellation and timeout handling for stalled reads.
- **Recover progress relay connections** - Time out stalled WebSocket handshakes, close pending sockets during shutdown, recover from socket errors without close events, and retry failed setup or renewal while calls remain active.

## [@githits/mcp 0.42.0] - 2026-12-03

Hosted MCP users receive these changes after the hosted service adopts and deploys this version.

### Added

- **vcpkg port vulnerability reports** - `pkg_vulns` accepts exact port revisions such as `vcpkg:openssl@3.6.1#2` and discloses partial advisory coverage.
- **Verified vcpkg source fixes** - Related advisories in `pkg_vulns` show the exact port release whose source contains the upstream fix when verified. Verbose and JSON output include the source and fix commits. Package applicability remains unproved for these Related advisories.

### Changed

- **MCP SDK v2 server API** - Embedders must migrate to the TypeScript SDK v2 `McpServer` and `ServerContext`. [Migration guide](https://github.com/githits-com/githits-cli/blob/main/packages/mcp/README.md#mcp-typescript-sdk-v2)
- **Claude Code session grouping** - The `@githits/mcp/client` header builder uses a hash of the Claude Code conversation ID when available. `GITHITS_SESSION_ID` remains the explicit override.
- **Combined package overview security** - `pkg_info` includes package-attributed repository findings in selected-release counts and preserves uncertainty. Use `advisoryHistory.recent` for native advisory history in JSON. The deprecated alias `vulnerabilities.recent` remains available when the selected security result is available. When selected security is unavailable, the response omits `vulnerabilities` and still reports available native history. A recoverable security rate limit appears as `securityError` in JSON. Custom backends must provide the combined `packageInfo` schema and effective package assessment.

### Fixed

- **Prompt request cancellation during authentication** - Canceled MCP requests stop waiting for token lookup or refresh while shared refresh work continues.
- **Prompt HTTP cancellation** - Cancelled MCP tool calls stop waiting for a stalled HTTP request or response body.
- **Release completed HTTP deadlines** - GitHits service requests clear their deadline when response consumption finishes, freeing request context promptly while retaining cancellation and timeout handling for stalled reads.
- **Recover progress relay connections** - Time out stalled WebSocket handshakes, close pending sockets during shutdown, recover from socket errors without close events, and retry failed setup or renewal while calls remain active.

## [githits 0.41.0] - 2026-11-19

### Added

- **Native lifecycle inspection** - Show lifecycle warnings for the selected release and package in the default overview. Use `--verbose` for the full publisher explanation and source evidence.
- **Combined package vulnerability findings** - Count repository findings attributed to the package alongside its other advisories. Unproved matches appear under Related, outside package counts. Use `--verbose` or JSON for per-finding provenance and `--details` for full OSV reports.

### Changed

- **Typed package read guidance** - Help explains exact published versions and numeric prefixes. For example, `npm:express@5` selects the newest eligible stable 5.x.y release. Use `from..to` for release comparisons.

### Removed

- **Upgrade review keyword heuristics** - Upgrade reviews use classified changelog statements. Clients reading JSON should migrate from `signals`, `keywordEntries`, `totalKeywordEntries`, `breakingSignals`, `migrationSignals`, and `withBreakingSignals` to statement evidence.

### Fixed

- **Copyable CLI navigation** - List prints the full `githits read` command. List and grep quote path operands, and missing-file errors show the directory to list.
- **Incomplete changelog analysis** - Changelog and upgrade review keep available unclassified notes, distinguish unfinished GitHits analysis from missing publisher notes, and show the exact release to retry.
- **Empty package inventory guidance** - Empty package inventories show the backend explanation and any pinned repository-root retry.
- **Package inventory recovery** - When package scope is unavailable, the pinned repository retry preserves selection controls and uses repository-relative paths.
- **Grep context recovery** - The CLI reports the ten-line context cap in a shorter notice.
- **Preparation wait advice** - Grep errors, reads with a pending refresh, and ended searches with pending sources give bounded wait guidance and show estimates when available.
- **Partial grep source refusals** - Partial grep results retain published-release source refusals and show up to three nearby refs. JSON preserves all recovery details.
- **Preserve literal read paths** - Reads preserve surrounding filename whitespace. Use `--literal-path` for filenames ending in a numeric colon suffix.
- **Queued search sources** - Queued sources show as preparation while work is active and no longer trigger failure warnings on completed searches.
- **Readable recovery guidance** - Missing files and pending sources give shorter next steps. Search distinguishes continuing work, fetching another page, and checking for newer results.
- **Repository provider throttling** - Errors preserve the provider scope and precise retry delay when available. Partial package overviews keep available data and name the metadata that could not be fetched.
- **Compact search sources** - Search and search-status show matched source provenance once, with snapshot and website crawl details.

### Security

- **Patched Node toolchain** - CI and repository development use Node 24.22.3. Update your own CLI or stdio MCP runtime separately to get the [November 2026 security fixes](https://nodejs.org/en/blog/vulnerability/november-2026-security-releases).

## [@githits/mcp 0.41.0] - 2026-11-19

Hosted MCP users get these changes when the hosted service updates to 0.41.0.

### Added

- **Native lifecycle inspection** - Show lifecycle warnings for the selected release and package in the default overview. Use `verbose: true` for the full publisher explanation and source evidence.
- **Combined package vulnerability findings** - Count repository findings attributed to the package alongside its other advisories. Unproved matches appear under Related, outside package counts. Use `verbose: true` or JSON for per-finding provenance and `details: true` for full OSV reports.

### Changed

- **Typed package read guidance** - Help explains exact published versions and numeric prefixes. For example, `npm:express@5` selects the newest eligible stable 5.x.y release. Use `from..to` for release comparisons.

### Removed

- **Upgrade review keyword heuristics** - Upgrade reviews use classified changelog statements. Clients reading JSON should migrate from `signals`, `keywordEntries`, `totalKeywordEntries`, `breakingSignals`, `migrationSignals`, and `withBreakingSignals` to statement evidence.

### Fixed

- **Incomplete changelog analysis** - Changelog and upgrade review keep available unclassified notes, distinguish unfinished GitHits analysis from missing publisher notes, and show the exact release to retry.
- **Empty package inventory guidance** - Empty package inventories show the backend explanation and any pinned repository-root retry.
- **Package inventory recovery** - When package scope is unavailable, the pinned repository retry preserves selection controls and uses repository-relative paths.
- **Grep context recovery** - Grep accepts larger context requests and reports the cap of ten lines per side in text and JSON.
- **Preparation wait advice** - Grep errors, reads with a pending refresh, and ended searches with pending sources give bounded wait guidance and show estimates when available.
- **Partial grep source refusals** - Partial grep results retain published-release source refusals and show up to three nearby refs. JSON preserves all recovery details.
- **Preserve literal read paths** - Reads preserve surrounding filename whitespace. Pass the exact filename in `path` and line bounds in their own arguments.
- **Queued search sources** - Queued sources show as preparation while work is active and no longer trigger failure warnings on completed searches.
- **Readable recovery guidance** - Missing files and pending sources give shorter next steps. Search distinguishes continuing work, fetching another page, and checking for newer results.
- **Repository provider throttling** - Errors preserve the provider scope and precise retry delay when available. Partial package overviews keep available data and name the metadata that could not be fetched.
- **Compact search sources** - Search and search-status show matched source provenance once, with snapshot and website crawl details.

## [githits 0.40.3] - 2026-11-09

### Changed

- **API key handling** - Simplify API key handling. Existing keys and browser sign-in continue to work as before, with no changes needed from you.

## [@githits/mcp 0.40.2] - 2026-11-09

### Changed

- **API key handling** - Handle API keys consistently across formats. Custom authentication integrations now decide whether credentials can be refreshed.

## [githits 0.40.2] - 2026-11-09

### Removed

- **Documentation changelog automation** - Remove the release-time Mintlify trigger; Autopilot now starts changelog runs on merges to main that change CHANGELOG.md.

### Fixed

- **API key compatibility** - Treat `sk-githits-` personal keys and `sk-githits-proj-` project keys as non-refreshable credentials, skipping OAuth refresh attempts in the shared CLI/MCP request wrapper. Existing `ghi-` and `gh-proj-` keys continue to work.

### Security

- **Patch the CLI HTTP client** - Published `githits` now depends on undici 7.30.2, fixing cache and redirect response leaks between users, an SRI bypass, and cache denial of service (CVE-2026-116592, CVE-2026-116630, CVE-2026-120474, CVE-2026-120415, CVE-2026-120222, and CVE-2026-120423).

## [@githits/mcp 0.40.1] - 2026-11-09

### Fixed

- **API key compatibility** - Treat `sk-githits-` personal keys and `sk-githits-proj-` project keys as non-refreshable credentials, skipping OAuth refresh attempts in the shared CLI/MCP request wrapper. Existing `ghi-` and `gh-proj-` keys continue to work.

## [githits 0.40.1] - 2026-11-05

### Fixed

- **Claude plugin listing links** - Declare support, documentation, and terms of service URLs in the generated Claude plugin manifests.

## [githits 0.40.0] - 2026-11-05

### Added

- **Full OSV advisory reports** - Read full current advisory Markdown and source metadata with `pkg vulns --details`, retaining assessments alongside source failures. Reports follow finding groups with original assessment context; `vulns --verbose` adds OSV schema, related/upstream IDs and credits. Assessments show nonredundant matched ranges and label aggregate fixes Candidate fix versions. Requires the backend's typed source fields. Package skill guidance and examples now cover these controls.
- **Release changelog drafts** - Successful CLI releases call a reusable Mintlify Draft changelog workflow that also supports manual runs; missing configuration skips with a notice, and failed Mintlify requests cannot fail the release.

### Fixed

- **Claude plugin packaging** - Generate a self-contained `plugins/claude` payload without monorepo dependency files, use it in the Claude marketplace, and make the SVG icon compatible with Claude's validator. Directory review requires a new submission targeting this folder because an existing submission's folder cannot be changed.

## [@githits/mcp 0.40.0] - 2026-11-05

Requires the backend's typed OSV source fields. Hosted clients receive these
changes after the released package is adopted and deployed by `remote-mcp`.

### Added

- **Full OSV advisory reports** - Set `pkg_vulns` `details: true` for full current advisory Markdown and source metadata on selected direct advisories. Source failures retain assessments with per-source diagnostics. Text advertises report follow-ups and orders reports by finding group with original assessment context; discovery describes full reports and warns against relying on memory. Assessments show nonredundant matched ranges and label aggregate fixes Candidate fix versions. Source prose does not recompute affectedness or establish a safe upgrade.

## [githits 0.39.0] - 2026-11-04

### Added

- **Advisory ID lookup** - Add CLI-only `githits vulns <ids...>` for CVE and OSV IDs, with attributed affected packages, normalized ranges, source-reported fixes, and explicit partial outcomes. Text and JSON read all available package pages; `--verbose` adds original source evidence, including with `--json`. Requires the cohesive PkgSeer lookup backend; MCP has no equivalent tool.

### Changed

- **Compact advisory lookup** - Lead with reported CVSS and linked affected packages, preserve source disagreements and trust markers, and show recovery actions and truncation explicitly. JSON separates package evidence, shared sources, coverage, and diagnostics; source fix lists do not establish safe upgrades.

### Fixed

- **Show the selected package release** - CLI package overviews use the default selected release and its publish date, and explain a skipped registry latest. JSON adds `latestVersion`, `latestVersionPublishedAt`, and `registryLatestDifference`; `version` is omitted when no release is selected. Requires the public API's selected-release fields.
- **Advisory eval telemetry** - Count CLI-only `vulns` calls in agent-eval traces.

## [@githits/mcp 0.39.0] - 2026-11-04

Requires the public API's selected-release fields. Hosted clients receive this
change after the released package is adopted and deployed by `remote-mcp`.

### Fixed

- **Show the selected package release** - Package overviews use the default selected release and its publish date, and explain a skipped registry latest. JSON adds `latestVersion`, `latestVersionPublishedAt`, and `registryLatestDifference`; `version` is omitted when no release is selected. Custom service implementations must supply the selected `version` and `publishedAt` rather than relying on `latestVersion` for the overview.

## [githits 0.38.1] - 2026-11-03

### Changed

- **Shorter agent guidance** - Condense MCP guidance, tool descriptions, CLI help, and public skills around direct lookups, symbol following, result reuse, and bounded recovery. Preserve discovery sentences, source trust rules, and version and coverage limits. Hosted MCP clients receive the changes after the MCP package is released and deployed.

### Fixed

- **Research recovery guidance** - Explain that request cooldowns apply across targets, questions, and threads; wait until the daily reset when applicable, and retry timeouts only when needed with sufficient execution time.
- **Research daily-limit recovery** - Show a scoped search example with a fixed query placeholder after a daily Research limit when an explicit search-compatible target is available, preserving the original error and diagnostics in text and JSON.
- **CLI eval accuracy** - Count unified grep and research commands and Windows launchers in agent traces, and provide a checkout-specific PowerShell launcher for skill evaluations.

## [@githits/mcp 0.38.1] - 2026-11-03

### Changed

- **Shorter agent guidance** - Condense MCP guidance, tool descriptions, and argument descriptions around direct lookups, symbol following, result reuse, and bounded recovery. Preserve discovery sentences, source trust rules, and version and coverage limits. Hosted clients receive the changes after the released package is adopted and deployed.

### Fixed

- **Research recovery guidance** - Explain that request cooldowns apply across targets, questions, and threads; wait until the daily reset when applicable, and retry timeouts only when needed with sufficient execution time.

## [githits 0.38.0] - 2026-11-03

### Added

- **Generated release-note evidence** - Changelog and upgrade review use compact generated-source and status markers. JSON omits boilerplate notices and duplicate text, and bounds commit evidence to one locator with an omitted-count.
- **Googlesource HTTPS targets** - Search, read, list, grep and diff accept public `*.googlesource.com` project URLs with refs and HTTPS replay pointers. HTTPS-only parsing rejects all ports, preserves project case and normalizes one terminal `.git`/slash; resolver replay uses HTTPS addresses, and hosted MCP requires package adoption and deployment.
- **Pub package addresses** - Accept `pub:` package targets across CLI and MCP package analysis, resolution, and source/docs requests while preserving backend evidence and errors. The package Agent Skill lists Pub registry guidance with this release.

### Changed

- **CLI regex guidance** - Clarify alternation versus literal pipes and route-specific literal-text requirements in both grep help surfaces without expanding help output.

### Fixed

- **CLI argument tolerance** - Accept exact single-line `--lines N` reads, reject line coordinates outside GraphQL's integer range, and cap excessive valid grep context at 10 with text or structured JSON reporting. Clarify file/directory selectors in grep help; MCP context limits and public skills remain unchanged.
- **Dependency source identity** - Preserve graph registry namespaces in transitive package and importer JSON, distinguish SDK sources in text, and display MCP importer provenance when requested.
- **Replayable resolver targets** - Use the backend's required `searchTarget` for CLI/MCP follow-ups and retain a differing `canonicalKey` in candidate JSON. Googlesource HTTPS and scoped site addresses now replay correctly; custom resolver service implementations must supply `searchTarget` on results and references.
- **Smoke auth isolation** - Default disposable live-smoke homes to file storage while preserving explicit storage overrides, so unauthenticated probes return auth guidance without depending on host Keychain configuration.
- **Sign-in recovery** - Example search and Research provide a sign-in link when needed. Interactive CLI and local MCP can open the page automatically. Finish signing in, then retry the request.

## [@githits/mcp 0.38.0] - 2026-11-03

Custom resolver service implementations must supply `searchTarget` on results
and references. Hosted clients receive these changes after the released package
is adopted and deployed by `remote-mcp`.

### Added

- **Generated release-note evidence** - Changelog and upgrade review use compact generated-source and status markers. JSON omits boilerplate notices and duplicate text, and bounds commit evidence to one locator with an omitted-count.
- **Googlesource HTTPS targets** - Search, read, list, grep and diff accept public `*.googlesource.com` project URLs with refs and HTTPS replay pointers. HTTPS-only parsing rejects all ports, preserves project case and normalizes one terminal `.git`/slash; resolver replay uses HTTPS addresses, and hosted MCP requires package adoption and deployment.
- **Pub package addresses** - Accept `pub:` package targets across MCP package analysis, resolution, and source/docs requests while preserving backend evidence and errors.

### Fixed

- **Dependency source identity** - Preserve graph registry namespaces in transitive package and importer JSON, distinguish SDK sources in text, and display MCP importer provenance when requested.
- **Replayable resolver targets** - Use the backend's required `searchTarget` for MCP follow-ups and retain a differing `canonicalKey` in candidate JSON. Googlesource HTTPS and scoped site addresses now replay correctly; custom resolver service implementations must supply `searchTarget` on results and references.
- **Sign-in recovery** - `get_example` and `research` provide a sign-in link when needed. Local MCP can open the page automatically. Finish signing in, then retry the request.

## [githits 0.37.0] - 2026-10-29

### Added

- **Upgrade migration guides** - Show available migration-guide links in CLI and MCP upgrade reviews and preserve them in JSON.

### Fixed

- **Self-contained MCP descriptions** - Remove retired tool names and migration prose, trim repeated guidance, and preserve current tool selection and follow-up instructions. Hosted clients receive the changes after the MCP package is released and deployed by the hosted server.

## [@githits/mcp 0.37.0] - 2026-10-29

### Added

- **Upgrade migration guides** - Show available migration-guide links in MCP upgrade reviews and preserve them in JSON. Hosted clients receive the changes after the MCP package is released and deployed by the hosted server.

### Fixed

- **Self-contained MCP descriptions** - Remove retired tool names and migration prose, trim repeated guidance, and preserve current tool selection and follow-up instructions. Hosted clients receive the changes after the MCP package is released and deployed by the hosted server.

## [githits 0.36.1] - 2026-10-27

### Fixed

- **Accurate MCP state annotations** - Classify `get_example` and `research` as non-read-only, non-idempotent operations because they consume credits and persist user-visible results or research threads. All built-in tools explicitly set all four boolean annotations; catalog and smoke checks reject stale classifications. Hosted clients receive the changes after the MCP package is adopted and deployed.

### Security

- **Scoped setup and package guidance** - Separate hosted connection from local onboarding, preserve user-selected setup scope, validate suggested setup commands, and require authorization for CLI execution, sign-in, and terms acceptance.
- **Bounded skill recovery and upgrade reviews** - Validate relayed sign-in links, stop onboarding when secure credential storage fails, and preserve setup authorization during recovery. Package upgrade reviews remain evidence-only unless the user requests implementing an upgrade.

## [@githits/mcp 0.36.1] - 2026-10-27

### Fixed

- **Accurate MCP state annotations** - Classify `get_example` and `research` as non-read-only, non-idempotent operations because they consume credits and persist user-visible results or research threads. All built-in tools explicitly set all four boolean annotations; catalog and smoke checks reject stale classifications. Hosted clients receive the changes after the MCP package is adopted and deployed.

## [githits 0.36.0] - 2026-10-26

Minor release adding compact package-path advisories to unified grep and
package source-match disclosures, with fixes for setup, path recovery,
preparation errors and progress. Existing commands and configuration keep working. Grep JSON now includes
`pathWarnings` as an array of compact warning strings.

### Added

- **Disclose package source correspondence** - Preserve backend source assessments in CLI/MCP JSON and show uncertain package-version matches inline beside the exact source revision. Shared notices remain independent of index freshness, including unified grep, both diff sides, and current/completed waited searches. The additive backend fields were verified in production during release preparation; hosted MCP adoption also requires the published package and remote-server deployment.
- **Package-path advisories** - Unified grep shows one compact warning per distinct package-path correction in CLI/MCP text and JSON, preserving results, failures and pending targets. Requires a backend exposing `GrepResult.pathWarnings`; injected grep providers must supply the warning array.

### Changed

- **Path scope guidance** - Clarify package-relative and repository-relative paths, preserve returned target/path pairs, and retain the original scope during indexing retries. The CLI includes the aligned public MCP skill update.
- **Public tagline** - The npm package, README, and plugin manifests now use "The infrastructure layer connecting agents to the open-source ecosystem."

### Fixed

- **Complete guidance installation and cleanup** - Guided setup copies and repairs skill reference files; uninstall removes those files and deletes instruction files left empty after removing GitHits guidance, while preserving unrelated content.
- **Grep preparation failures** - Classify missing, ambiguous, and unrecoverable targets from their per-target reasons instead of reporting them as indexing; preserve backend retryability and structured details while removing raw or redundant reason hints in CLI and MCP output.
- **Path recovery and symbol scope** - Shell-quote CLI recovery operands, preserve dash-leading paths, and identify the target used by ambiguous symbol candidate paths. Existing package and repository path scopes are unchanged.
- **No backwards step at the start of progress** - After the opening message (such as "Searching source code and docs..."), CLI and MCP progress no longer briefly switch to the backend's generic "Starting..." stage before the next real step.

### Security

- **Secret scanning** - Pull requests and main pushes scan introduced commits with the gitleaks OSS CLI, and a weekly workflow scans full history. Published package behavior is unchanged.
- **Patched Node toolchain** - CI and repository development now use Node 24.22.1 with the October 2026 security fixes; installed CLI and STDIO MCP users must update their own Node runtime separately.
- **Pinned GitHub Actions and Bun** - CI, eval, and release workflows install Bun 1.4.4 and pin third-party actions to full commit SHAs with version comments. Release jobs keep contents and id-token write only for tagging, trusted publishing, and Azure login.

## [@githits/mcp 0.36.0] - 2026-10-26

Minor release adding package-path advisories to unified grep and exporting
`GrepPathWarning` and `GrepPathSuggestion` from `@githits/mcp/client`. Injected
grep providers must supply `GrepResult.pathWarnings` (use `[]` when there are
no warnings). The concrete grep client requires backend support for that
field; production support was confirmed before release preparation. Tool JSON
exposes compact warning strings, while service clients retain structured
metadata. Hosted clients receive these changes after the released package is
adopted and deployed by `remote-mcp`.

### Added

- **Disclose package source correspondence** - Preserve backend source assessments in CLI/MCP JSON and show uncertain package-version matches inline beside the exact source revision. Shared notices remain independent of index freshness, including unified grep, both diff sides, and current/completed waited searches. The additive backend fields were verified in production during release preparation; hosted MCP adoption also requires the published package and remote-server deployment.
- **Package-path advisories** - Unified grep shows one compact warning per distinct package-path correction in CLI/MCP text and JSON, preserving results, failures and pending targets. Requires a backend exposing `GrepResult.pathWarnings`; injected grep providers must supply the warning array.

### Changed

- **Path scope guidance** - Clarify package-relative and repository-relative paths, preserve returned target/path pairs, and retain the original scope during indexing retries.

### Fixed

- **Grep preparation failures** - Classify missing, ambiguous, and unrecoverable targets from their per-target reasons instead of reporting them as indexing; preserve backend retryability and structured details while removing raw or redundant reason hints in CLI and MCP output.
- **Path recovery and symbol scope** - Shell-quote CLI recovery operands, preserve dash-leading paths, and identify the target used by ambiguous symbol candidate paths. Existing package and repository path scopes are unchanged.
- **No backwards step at the start of progress** - After the opening message (such as "Searching source code and docs..."), CLI and MCP progress no longer briefly switch to the backend's generic "Starting..." stage before the next real step. The package also exports `OPENING_STAGE` for consumers sharing that opening-stage policy.

## [githits 0.35.0] - 2026-10-20

Pre-1.0 minor release that shows the real GitHits stage in `githits research`
and `githits example` with an animated progress mark, and never delays a
command for progress. Existing commands, configuration and MCP setup keep
working.

### Added

- **Live progress in `githits research` and `githits example`, with an animated mark** - Both commands now show the real GitHits stage instead of rotating placeholder labels, next to a braille "narrowing" mark that converges on its target as the work progresses. They open on the first stage ("Resolving <target>...", "Searching source code and docs...") until live updates arrive. The local MCP server animates the same mark in its progress messages for hosts that display them (such as Claude Code). Frames are generated locally, so no extra network traffic is involved.

### Changed

- **Progress never delays a command** - The progress connection is set up in the background and only in an interactive terminal, so commands and tool calls start immediately. Updates published before the connection is ready are skipped.
- **Accurate example descriptions** - `githits example` routing guidance, the MCP quick-start routing table and the `githits-mcp` and `githits-code` skills now describe examples as drawn from projects across open source instead of "canonical" examples. Behavior is unchanged.

## [@githits/mcp 0.35.0] - 2026-10-20

Pre-1.0 minor release that animates progress messages with the GitHits
narrowing mark and makes `RelayReceiver` non-blocking. Existing hosts and
service implementations keep working unchanged; animation is on by default
only when a `progress` hook is set. Hosted MCP clients receive these changes
after adoption and deployment of the released MCP package.

### Added

- **Animated progress messages** - With a `progress` hook, `research` and `get_example` progress messages are animated locally with the GitHits narrowing mark (500 ms frames, fractional progress values so they keep increasing) from the start of the call until it returns, opening on the first stage until live updates arrive. The new `progressAnimation` option tunes or disables it. `narrowingFrame`, `narrowingText` and `focusForStage` are exported, and progress updates now carry the coarse backend stage.

### Changed

- **Non-blocking `RelayReceiver`** - The receiver chooses its relay ID locally and connects in the background, so calls never wait for the progress connection; `warm()` starts connecting ahead of the first call. Updates published before the connection is ready are skipped. The `connectWaitMs` and `firstConnectWaitMs` options are deprecated and ignored.
- **Accurate `get_example` description** - The tool description, its query argument and the quick-start routing table describe examples as drawn from projects across open source instead of "canonical" examples. Tool behavior is unchanged.

## [githits 0.34.0] - 2026-10-20

Pre-1.0 minor release that shows live progress for long-running `research` and
`get_example` calls in MCP hosts that display progress. Existing commands,
configuration and MCP setup keep working.

### Added

- **Live progress for `research` and `get_example`** - When an MCP host requests progress, the local MCP server now forwards GitHits status updates as `notifications/progress` while these long-running tools work; hosts that display them (such as Claude Code) show the current stage under the running call. Progress is best effort and authorized by the caller's own token: if it is unavailable, calls run exactly as before and the final result is unchanged.

### Fixed

- **No refresh attempt for project API keys** - Authentication failures with a `gh-proj-` project API key no longer trigger a credential refresh, matching personal `ghi-` API tokens; only signed-in sessions refresh.

## [@githits/mcp 0.34.0] - 2026-10-20

Pre-1.0 minor release that adds optional live progress for `research` and
`get_example`. Existing hosts and service implementations keep working
unchanged; progress is used only when a host passes the new `progress` option
and the client sends a progress token. Hosted MCP clients receive these changes
after adoption and deployment of the released MCP package.

### Added

- **Live progress for `research` and `get_example`** - An optional `progress` server option forwards GitHits status updates as `notifications/progress` while these tools work, only when the client sends a progress token. The new credential-free `RelayReceiver` receives operation progress over one shared WebSocket, authorized by the caller's own token or by a service credential supplied at runtime. Progress is best effort: if it is unavailable or rejected, calls run unchanged and the final result is authoritative. The package now depends on `ws`.

### Fixed

- **No refresh attempt for project API keys** - Authentication failures with a `gh-proj-` project API key no longer trigger a credential refresh in the bundled services, matching personal `ghi-` API tokens; only signed-in sessions refresh.

## [githits 0.33.0] - 2026-10-20

Pre-1.0 minor release that adds Launchpad Git targets, package registry
repository provenance and clearer grep coverage and recovery. Existing
commands and configuration keep working.

### Added

- **Registry repository provenance** - Package info adds the metadata-supplying registry repository name and URL under `Package registry`, after `Repository`; info, dependency and vulnerability JSON retain `registryRepository: {id,name,url}` when proven. The `packageInfo.selectedVersion.registryRepository` schema must be deployed to production before release or hosted adoption. Unknown evidence is omitted; existing inspection arguments and latest-only behavior are unchanged.

- **Launchpad Git targets and shortcuts** - Search, read, list, grep and diff accept complete owner-qualified Launchpad Git paths and mutable project, distribution-source and owner-scoped defaults through `launchpad:`, case-insensitive `lp:` and supported HTTPS URLs. The backend resolves shortcut owners; follow-up actions retain canonical repository identities and refs. The CLI code skill and reference include the released addressing and replay rules. Bazaar is unsupported. Unequal raw diffs currently return nonretryable `RAW_DIFF_UNAVAILABLE`; equal-commit comparisons return an empty inventory.

### Fixed

- **Accurate grep coverage and recovery** - Text distinguishes complete empty searches from preparation, unavailable content and partial coverage. Retry guidance names eligible original targets and exact cursor/preparation controls, retains source-specific failure reasons and says whether unchanged retries are supported. Missing failure details and unknown retryability remain explicit.

## [@githits/mcp 0.33.0] - 2026-10-20

Pre-1.0 minor release that adds Launchpad Git targets, package registry
repository provenance and clearer grep coverage and recovery. Existing hosts
and service implementations keep working unchanged. Hosted MCP clients receive these changes after adoption and
deployment of the released MCP package.

### Added

- **Registry repository provenance** - Package info adds the metadata-supplying registry repository name and URL under `Package registry`, after `Repository`; info, dependency and vulnerability JSON retain `registryRepository: {id,name,url}` when proven. The `packageInfo.selectedVersion.registryRepository` schema must be deployed to production before release or hosted adoption. Unknown evidence is omitted; existing inspection arguments and latest-only behavior are unchanged.

- **Launchpad Git targets and shortcuts** - Search, read, list, grep, resolve and diff admission accept complete owner-qualified Launchpad Git paths and mutable project, distribution-source and owner-scoped defaults through `launchpad:`, case-insensitive `lp:` and supported HTTPS URLs. The backend resolves shortcut owners; follow-up actions retain canonical repository identities and refs. `quick_start` includes the addressing guidance. Bazaar is unsupported. Unequal raw diffs currently return nonretryable `RAW_DIFF_UNAVAILABLE`; equal-commit comparisons return an empty inventory.

### Fixed

- **Accurate grep coverage and recovery** - Text distinguishes complete empty searches from preparation, unavailable content and partial coverage. Retry guidance names eligible original targets and exact cursor/preparation controls, retains source-specific failure reasons and says whether unchanged retries are supported. Missing failure details and unknown retryability remain explicit.

## [githits 0.32.0] - 2026-10-19

Pre-1.0 minor release that accepts `cargo:` as a crates.io registry alias and
makes cancelled local MCP tool calls stop their in-flight requests. No command,
flag or configuration changes are required.

### Added

- **Cargo registry input alias** - Package targets accept `cargo:` (and the structured registry value `cargo`) as an alias for public crates.io `crates:` / `crates` across package, search, navigation, changelog and diff commands and the local MCP tools. Output and canonical registry identities remain `crates`. The `githits-package` and `githits-code` skills note the alias.

### Fixed

- **Cancelled MCP tool calls abort their requests** - When an MCP host cancels a tool call or the client disconnects, the local MCP `list`, `read`, `grep`, `resolve_target`, `code_diff`, `pkg_info`, `pkg_vulns`, `pkg_deps`, `pkg_changelog` and `pkg_upgrade_review` tools now abort their in-flight GitHits requests instead of running to completion, matching `get_example`, `search`, `search_status` and `research`. Cancelled calls are not retried after a credential refresh.

## [@githits/mcp 0.32.0] - 2026-10-19

Pre-1.0 minor release that accepts `cargo:` as a crates.io registry alias and
forwards caller cancellation to every network-backed tool. Existing hosts and
custom service implementations keep working unchanged. Hosted MCP clients
receive these changes after adoption and deployment of the released MCP
package.

### Added

- **Cargo registry input alias** - Package targets and structured registry inputs accept `cargo:` / `cargo` as an alias for public crates.io `crates:` / `crates`. Constructed requests, retry actions and canonical registry identities remain `crates` / `CRATES`; registry lists and type guards are unchanged.

### Fixed

- **Cancelled tool calls abort their requests** - `list`, `read`, `grep`, `resolve_target`, `code_diff`, `pkg_info`, `pkg_vulns`, `pkg_deps`, `pkg_changelog` and `pkg_upgrade_review` forward the MCP request's abort signal, so a cancelled call or closed connection aborts the in-flight GitHits request, matching `get_example`, `search`, `search_status` and `research`. Cancelled calls are not retried after a credential refresh. Service interfaces accept an optional trailing `{ signal }` argument, exported as `ServiceRequestOptions` from `@githits/mcp/client`; bundled implementations honor it, and custom implementations should forward `options?.signal` to their own requests. Calls without a signal keep their single-argument shape.

## [githits 0.31.0] - 2026-10-19

Pre-1.0 minor release that makes research stable and adds unknown
vulnerability assessments. Research no longer requires
`[experimental] tools = true`. Vulnerability reports gain an `unknown` advisory
scope and unknown counts in text and JSON.

### Added

- **Stable research** - `githits research` and the local MCP `research` tool are available by default; `[experimental] tools = true` is no longer needed. Routing guidance is included in `quick_start` and the `githits-mcp` skill. Research rate-limit errors distinguish a short-term limit (retry after the given seconds) from the daily limit, which resets at 00:00 UTC.

- **Unknown vulnerability assessments** - `pkg vulns` and `pkg_vulns` accept `--scope unknown` / `scope:"unknown"` for advisories that could not be evaluated, with readable reasons, for direct and `--transitive` reports. Reports show unknown counts and explain the uncertainty in text; JSON retains assessment status, complete count partitions and unknown-only packages. Transitive text labels confirmed negatives as non-affecting and sorts package count lines by registry, then name. Upgrade reviews retain direct unknown counts.

### Changed

- **Research question guidance** - Research guidance tells agents to ask the question directly, since answers always include their sources; to pass a package or repository target rather than a documentation site, since research covers both code and docs; and, when research returns candidates, to retry with the one matching the question's project instead of asking the user.

- **Public skill guidance** - The `githits-code` skill covers `githits research` and its MCP mapping; the `githits-package` skill and reference cover the `unknown` vulnerability scope.

### Fixed

- **Concrete package target examples** - MCP target guidance writes packages as `<registry>:<name>@version` with `npm:express` and `pypi:requests@2.32.3` examples, so agents no longer send the placeholder `registry:` prefix literally.

- **Version and ref recovery** - Version-not-found and ref-not-found errors keep registry version and repository ref suggestions in CLI/MCP JSON and render concise messages with retry actions in native CLI or MCP syntax.

## [@githits/mcp 0.31.0] - 2026-10-19

Pre-1.0 minor release that adds `research` to the stable public tool inventory
and unknown vulnerability assessments. Breaking for custom hosts:
`McpToolServices` now requires `agenticAskService`. Construct
`AgenticAskServiceImpl` from `@githits/mcp/client` with the GitHits REST API
base URL (the same `apiUrl` used by `GitHitsServiceImpl`), the request's token
provider, client headers and user agent; see the package README. Hosted MCP
clients receive these changes after adoption and deployment of the released
MCP package.

### Added

- **Stable research** - The public inventory registers the `research` tool by default, with routing guidance in `quick_start`. `@githits/mcp/client` exports `AgenticAskServiceImpl`, `AGENTIC_ASK_REQUEST_TIMEOUT_MS` and the research request/response types; `@githits/mcp/tools` exports `createResearchTool` and `ResearchMcpArgs`. Research answers can take a few minutes, so hosts should keep request and MCP client timeouts above the service deadline or pass a lower `timeoutMs`. Rate limits map to `RATE_LIMITED`: the short-term limit is retryable after `retryAfterSeconds`, while the daily limit sets `details.rateLimitScope: "daily"` and is not retryable before 00:00 UTC. Breaking: providers must supply `agenticAskService` in `McpToolServices`.

- **Unknown vulnerability assessments** - `pkg_vulns` accepts `scope:"unknown"` for advisories that could not be evaluated, with readable reasons, for direct and transitive reports. Reports show unknown counts and explain the uncertainty in text; JSON retains assessment status, complete count partitions and unknown-only packages. Transitive text labels confirmed negatives as non-affecting and sorts package count lines by registry, then name. Upgrade reviews retain direct unknown counts.

### Changed

- **Research question guidance** - Research guidance tells agents to ask the question directly, since answers always include their sources; to pass a package or repository target rather than a documentation site, since research covers both code and docs; and, when research returns candidates, to retry with the one matching the question's project instead of asking the user.

### Fixed

- **Concrete package target examples** - Target guidance writes packages as `<registry>:<name>@version` with `npm:express` and `pypi:requests@2.32.3` examples, so agents no longer send the placeholder `registry:` prefix literally.

- **Version and ref recovery** - Version-not-found and ref-not-found errors keep registry version and repository ref suggestions in JSON and render concise messages with MCP retry actions.

## [githits 0.30.0] - 2026-10-15

Pre-1.0 minor release with complete parsed changelog statements and shared
change filters. Changelog JSON consumers needing original bodies must request
`--verbatim --json` / `verbatim:true,format:"json"`. Upgrade-review JSON replaces
`changelog.riskItems` with `changelog.statements` and removes
`riskCoverage.itemsOmitted`. The production API must support the aggregate
statement schema. Hosted MCP clients receive these changes after adoption and
deployment of the released MCP package.

### Changed

- **Complete changelog statements** - Package changelogs now default to all parsed bullets with available agent classifications, compact kind tags with bracketed action markers, uncertainty, coverage and nearby sources; no-impact statements stay plain bullets. `changes` filters actionable, important or all statements before pagination. `verbatim` shows full original notes instead; `verbose` is its deprecated alias. Timeline-only omission skips parsing/classification. Default JSON replaces raw bodies and risk-only fields with complete statement evidence; use `--verbatim --json` / `verbatim:true,format:"json"` for original bodies.

- **Research source guidance** - Describe local MCP `research` results as verified answers whose sources should be cited directly, with a source read only when the answer lacks a needed detail; sources remain MCP read calls by default.

- **Complete upgrade changelog evidence** - Upgrade reviews collect every matching parsed statement with source links, context and backend-owned uncertainty; add actionable, important and all filters while keeping whole-range batch triage. JSON replaces changelog.riskItems with changelog.statements and removes riskCoverage.itemsOmitted; the public MCP smoke helper adopts that contract. Release and hosted adoption require the aggregate statement schema in production.

- **Package skill guidance** - Update the CLI package skill and reference for statement filters, original-note views and the changelog/upgrade-review JSON migrations.

### Fixed

- **Complete-evidence smoke validation** - Accept uncapped changelog and upgrade-review text in live CLI/MCP smoke checks while retaining compact-output budgets; align upgrade-review assertions with the current classification heading, coverage and selection.

- **Consistent CLI JSON failures** - Return structured error envelopes for argument parsing and top-level auth, storage, and unexpected failures under `--json`; suppress routine update notices in JSON mode while preserving help/version and mandatory-update behavior.

## [@githits/mcp 0.30.0] - 2026-10-15

Pre-1.0 minor release with complete parsed changelog statements and shared
change filters. Changelog JSON consumers needing original bodies must request
`--verbatim --json` / `verbatim:true,format:"json"`. Upgrade-review JSON replaces
`changelog.riskItems` with `changelog.statements` and removes
`riskCoverage.itemsOmitted`. The production API must support the aggregate
statement schema. Hosted MCP clients receive these changes after adoption and
deployment of the released MCP package.

### Changed

- **Complete changelog statements** - Package changelogs now default to all parsed bullets with available agent classifications, compact kind tags with bracketed action markers, uncertainty, coverage and nearby sources; no-impact statements stay plain bullets. `changes` filters actionable, important or all statements before pagination. `verbatim` shows full original notes instead; `verbose` is its deprecated alias. Timeline-only omission skips parsing/classification. Default JSON replaces raw bodies and risk-only fields with complete statement evidence; use `--verbatim --json` / `verbatim:true,format:"json"` for original bodies.

- **Complete upgrade changelog evidence** - Upgrade reviews collect every matching parsed statement with source links, context and backend-owned uncertainty; add actionable, important and all filters while keeping whole-range batch triage. JSON replaces changelog.riskItems with changelog.statements and removes riskCoverage.itemsOmitted; the public MCP smoke helper adopts that contract. Release and hosted adoption require the aggregate statement schema in production.

### Fixed

- **Complete-evidence smoke validation** - Accept uncapped changelog and upgrade-review text in live CLI/MCP smoke checks while retaining compact-output budgets; align upgrade-review assertions with the current classification heading, coverage and selection.

## [githits 0.29.0] - 2026-10-12

Minor release with version-grouped upgrade evidence and expanded JSON statement
data. Agent classifications describe release-note statements; callers still
assess applicability and verify upgrades locally. The backing API must support
the new statement and coverage fields. Hosted MCP clients receive these changes
after adoption and deployment of the released MCP package.

### Added

- **Upgrade statement evidence** - Show bulleted agent-classified release-note quotes grouped by version with sources listed once, separate lexical keyword matches and honest coverage in CLI/MCP upgrade reviews, preserve raw quotes and model provenance in JSON, present backend ambiguity as uncertainty and oversize statements explicitly, and use pre-cap backend totals to summarize and rank batch triage by confident action count without assigning package verdicts.

- **Statement source data** - Preserve backend statement URLs independent of sampled entries and return complete uncut statements in CLI/MCP JSON, selecting large full text only for JSON while leaving terminal output design unchanged.

### Changed

- **Upgrade review text** - Remove the redundant compatibility disclaimer from CLI/MCP upgrade-review reports while retaining agent attribution and factual statement evidence.

- **Upgrade note navigation** - Put available note references beside each version, use statement URLs beyond sampled entries, identify agent classification in the Changes heading, and remove redundant section counts and keyword rows for already quoted evidence in CLI/MCP text.

## [@githits/mcp 0.29.0] - 2026-10-12

Minor release with version-grouped upgrade evidence and expanded JSON statement
data. Agent classifications describe release-note statements; callers still
assess applicability and verify upgrades locally. The backing API must support
the new statement and coverage fields. Hosted MCP clients receive these changes
after adoption and deployment of the released MCP package.

### Added

- **Upgrade statement evidence** - Show bulleted agent-classified release-note quotes grouped by version with sources listed once, separate lexical keyword matches and honest coverage in CLI/MCP upgrade reviews, preserve raw quotes and model provenance in JSON, present backend ambiguity as uncertainty and oversize statements explicitly, and use pre-cap backend totals to summarize and rank batch triage by confident action count without assigning package verdicts.

- **Statement source data** - Preserve backend statement URLs independent of sampled entries and return complete uncut statements in CLI/MCP JSON, selecting large full text only for JSON while leaving terminal output design unchanged.

### Changed

- **Upgrade review text** - Remove the redundant compatibility disclaimer from CLI/MCP upgrade-review reports while retaining agent attribution and factual statement evidence.

- **Upgrade note navigation** - Put available note references beside each version, use statement URLs beyond sampled entries, identify agent classification in the Changes heading, and remove redundant section counts and keyword rows for already quoted evidence in CLI/MCP text.

## [githits 0.28.0] - 2026-10-09

Pre-1.0 minor release with breaking wait behavior. Search and search-status
`--wait` values now use integer milliseconds: replace `--wait 30` or
`--wait 30s` with `--wait 30000` for 30 seconds. Seconds suffixes are no longer
accepted. Omitted indexing waits default to 30000 ms; use explicit zero for
non-waiting requests. Hosted clients receive MCP changes after adoption and
deployment of the released MCP package.

### Added

- **Portable upgrade scorer** - Repository eval tooling compares a local Python
  dependency-upgrade candidate against its original source and lockfile using
  original tests and an independent probe, with documented setup and optional
  scenario-specific attribution rules.

### Changed

- **CLI wait units** - Search and search-status use milliseconds, matching other
  wait-bearing commands and emitted retry actions. Public CLI code guidance
  documents the migration and grep's new 30000 ms first-page default.

- **Shorter, sectioned GitHits guide** - The MCP skill and `quick_start` share a
  shorter guide for tool choice, workflow, targets, results, dependency upgrades,
  and external content. Selected tool descriptions retain per-tool mechanics.
  Guidance states the private-input boundary directly.

- **Upgrade verification workflow** - Required local before-and-after checks
  appear directly after tool selection in MCP guidance; CLI package guidance
  carries the same local checks. Agents preserve original source and
  lockfiles, record API responses, stored values and side effects beyond
  existing tests, compare after upgrading, fix unintended differences, and
  report verification gaps.

### Fixed

- **Consistent indexing waits and timeout errors** - Search/status, read, list,
  grep, and direct service clients default preparation waits to 30000 ms,
  including direct `searchStatus`, whose omitted wait previously used zero.
  Explicit zero and non-waiting grep cursor continuation are preserved. Longer
  waits receive HTTP headroom; GraphQL and example response-body expiry is
  classified as `TIMEOUT`.

### Security

- **CLI dependency security and compatibility** - Refresh runtime dependencies
  to address known direct and transitive advisories, and use maintained
  Commander 14 to preserve the advertised Node 20 support.

- **Workflow permissions** - CI and package-release workflows default to no
  token permissions and grant required access per job, preserving manual MCP
  publishing and validation.

## [@githits/mcp 0.28.0] - 2026-10-09

Pre-1.0 minor release with changed default wait behavior. Omitted indexing
preparation waits use 30000 ms, including direct `searchStatus`, whose omitted
wait previously used zero. Use explicit zero for non-waiting requests. Hosted
clients require adoption and deployment of this package.

### Changed

- **Shorter, sectioned GitHits guide** - The MCP skill and `quick_start` share a
  shorter guide for tool choice, workflow, targets, results, dependency upgrades,
  and external content. Selected tool descriptions retain per-tool mechanics.
  Guidance states the private-input boundary directly.

- **Upgrade verification workflow** - Required local before-and-after checks
  appear directly after tool selection. Agents preserve original source and
  lockfiles, record API responses, stored values and side effects beyond
  existing tests, compare after upgrading, fix unintended differences, and
  report verification gaps.

### Fixed

- **Consistent indexing waits and timeout errors** - Search/status, read, list,
  grep, and direct service clients default preparation waits to 30000 ms.
  Explicit zero and non-waiting grep cursor continuation are preserved. Longer
  waits receive HTTP headroom; GraphQL and example response-body expiry is
  classified as `TIMEOUT`.

## [githits 0.27.1] - 2026-10-07

Patch release. Hosted clients receive the MCP changes after adoption and
deployment of the released MCP package. Example source follow-ups require
supporting backends.

### Changed

- **Concise search and grep output** - Use plain outcome counts and shared
  Read, More results and Follow-up footers, retaining exact native actions,
  source/preparation provenance and meaningful coverage warnings without
  repeated header flags. JSON and request behavior are unchanged.

- **Example source follow-ups** - CLI examples explicitly request copyable
  source-read commands and MCP examples request read tool calls from
  supporting backends, retaining source links, licenses, and JSON envelopes.
  CLI text also strips terminal controls; JSON preserves the original
  Markdown.

### Fixed

- **Package review guidance** - Clarify that changelog ranges exclude the
  starting version and include the ending version across tool schemas, CLI
  help, text output, and skills. Encourage using upgrade-review signals to
  evaluate codebase impact, with changelog and source-diff tools available for
  details.

## [@githits/mcp 0.27.1] - 2026-10-07

Patch release. Hosted clients require adoption and deployment of this package.

### Changed

- **Concise search and grep output** - Use plain outcome counts and shared
  Read, More results and Follow-up footers, retaining exact native actions,
  source/preparation provenance and meaningful coverage warnings without
  repeated header flags. JSON and request behavior are unchanged.

- **Example source follow-ups** - MCP examples explicitly request read tool
  calls from supporting backends, retaining source links, licenses, and JSON
  envelopes.

### Fixed

- **Package review guidance** - Clarify that changelog ranges exclude the
  starting version and include the ending version in tool schemas,
  descriptions, and text output. Encourage using upgrade-review signals to
  evaluate codebase impact, with changelog and source-diff tools available for
  details.

## [githits 0.27.0] - 2026-10-06

Pre-1.0 minor release. Custom MCP service providers must now supply
`resolveTargetService`. Search returns partial results by default; use CLI
`--no-allow-partial` or MCP `allow_partial_results: false` for atomic results.
Production schema support was verified during release preparation; hosted clients
require adoption and deployment of the released MCP package.

### Added

- **Stable target resolution** - Enable `githits resolve` and `resolve_target`
  by default, with stable guidance, public resolver clients and smoke coverage.
  OSS dependency discovery wording and compact uncertainty/empty-result text
  guide follow-up calls. MCP providers must now supply `resolveTargetService`;
  hosted availability follows released-package adoption and deployment.

### Changed

- **Readable MCP errors** - Default and explicit text responses now explain
  failures in readable text, including early validation and service-provider
  failures. Request `format: "json"` when parsing the structured error
  envelope; its error codes, retryability and supplied metadata remain
  available.

- **Dated search snapshot provenance** - Shared CLI/MCP search and retained
  status text show independently known UTC commit dates without changing
  read-now or conditional wait advice; shared read and legacy navigation
  provenance retain full timestamps. Production backend schema deployment must
  be confirmed before client release or hosted adoption, or reads fail and
  search/status fallback drops target provenance.

- **Shared source and preparation rows** - Search/status, grep, list and
  annotated reads use consistent pinned source and actual-work identities,
  independently known dates and compact timing. List adds selected nullable
  commit timestamps without fetching detailed metadata for text. Confirm
  production backend schema support before client release or hosted adoption:
  GraphQL validates the complete list/read query even when directives skip
  fields. Search now defaults to partial results so ready sources contribute
  while others prepare; opt out with CLI --no-allow-partial or MCP
  allow_partial_results: false. Indexed alternatives stay with their
  preparation target. Grep hides backend input numbers in human text and puts
  read guidance after matches. Raw content, silent paths, JSON actions and
  native continuations remain unchanged.

- **Actionable indexing preparation** - Grep lists resolved sources and omitted
  targets separately, marks sources without results on the returned page,
  combines each omission's indexing status and timing, and places concise retry
  guidance after the matches. Waiting tools preserve uniform advisory indexing
  duration metadata and share timing/wait logic. Production backend schema
  deployment is required before client release or hosted adoption.

- **CLI skill parity** - Code and package skills route vague dependency names
  through stable `githits resolve` with the same selection gates as MCP. Code
  guidance documents the partial-search default and atomic opt-out.

### Fixed

- **Changelog preview precedence** - MCP `pkg_changelog` accepts `verbose:true`
  together with `body_lines` or `omit_bodies:true` and fetches and returns full
  bodies instead of rejecting redundant preview controls.

- **Consistent indexing messages** - Read, list, search and annotated legacy
  output share compact advisory total timing and native retry guidance. List
  preserves estimates supplied by zero-wait errors, distinguishes pending
  inventories from available data, and puts retry advice after cursor
  instructions; raw content and paths-only output stay clean.

- **Resolver eval accounting** - Include CLI `githits resolve` calls in agent-eval
  tool-call metrics and flag them as CLI fallbacks in MCP-only evaluations.

## [@githits/mcp 0.27.0] - 2026-10-06

Pre-1.0 minor release. Custom MCP service providers must now supply
`resolveTargetService`. Search returns partial results by default; use CLI
`--no-allow-partial` or MCP `allow_partial_results: false` for atomic results.
Production schema support was verified during release preparation; hosted clients
require adoption and deployment of the released MCP package.

### Added

- **Stable target resolution** - Enable `githits resolve` and `resolve_target`
  by default, with stable guidance, public resolver clients and smoke coverage.
  OSS dependency discovery wording and compact uncertainty/empty-result text
  guide follow-up calls. MCP providers must now supply `resolveTargetService`;
  hosted availability follows released-package adoption and deployment.

### Changed

- **Readable MCP errors** - Default and explicit text responses now explain
  failures in readable text, including early validation and service-provider
  failures. Request `format: "json"` when parsing the structured error
  envelope; its error codes, retryability and supplied metadata remain
  available.

- **Dated search snapshot provenance** - Shared CLI/MCP search and retained
  status text show independently known UTC commit dates without changing
  read-now or conditional wait advice; shared read and legacy navigation
  provenance retain full timestamps. Production backend schema deployment must
  be confirmed before client release or hosted adoption, or reads fail and
  search/status fallback drops target provenance.

- **Shared source and preparation rows** - Search/status, grep, list and
  annotated reads use consistent pinned source and actual-work identities,
  independently known dates and compact timing. List adds selected nullable
  commit timestamps without fetching detailed metadata for text. Confirm
  production backend schema support before client release or hosted adoption:
  GraphQL validates the complete list/read query even when directives skip
  fields. Search now defaults to partial results so ready sources contribute
  while others prepare; opt out with CLI --no-allow-partial or MCP
  allow_partial_results: false. Indexed alternatives stay with their
  preparation target. Grep hides backend input numbers in human text and puts
  read guidance after matches. Raw content, silent paths, JSON actions and
  native continuations remain unchanged.

- **Actionable indexing preparation** - Grep lists resolved sources and omitted
  targets separately, marks sources without results on the returned page,
  combines each omission's indexing status and timing, and places concise retry
  guidance after the matches. Waiting tools preserve uniform advisory indexing
  duration metadata and share timing/wait logic. Production backend schema
  deployment is required before client release or hosted adoption.

### Fixed

- **Changelog preview precedence** - MCP `pkg_changelog` accepts `verbose:true`
  together with `body_lines` or `omit_bodies:true` and fetches and returns full
  bodies instead of rejecting redundant preview controls.

- **Consistent indexing messages** - Read, list, search and annotated legacy
  output share compact advisory total timing and native retry guidance. List
  preserves estimates supplied by zero-wait errors, distinguishes pending
  inventories from available data, and puts retry advice after cursor
  instructions; raw content and paths-only output stay clean.

## [githits 0.26.0] - 2026-10-05

### Added

- **Stable source diff** - Make `githits code diff` and public MCP `code_diff`
  available by default, with repository-wide scope guidance, stable smoke/eval
  coverage, and bounded patch evidence. Custom MCP service providers must
  implement `codeDiff` on `codeNavigationService`; the built-in client already
  does. Hosted availability follows adoption and deployment of the released MCP
  package.

- **Refresh installed MCP guidance** - Local CLI MCP startup refreshes eligible
  older `githits-mcp` installations automatically; `skills.auto_update` and
  `GITHITS_DISABLE_SKILL_UPDATE` can disable it, while unrecognized and newer
  managed content is preserved.

- **Upgrade evidence routing workload** - Add a neutral Lodash upgrade workload
  with uninformative release notes to observe whether agents supplement upgrade
  assessment with exact source changes.

### Changed

- **Source diff graduation evidence** - Add a production CLI/MCP audit matrix
  and four neutral agent workloads covering repository refs, monorepo scope,
  unavailable-version recovery, and bounded patch evidence; the recorded
  baseline predates default-enabled graduation.

- **Documentation homepage** - Point the `githits` npm package and generated
  plugin homepage metadata to `https://docs.githits.com`.

- **Source diff CLI guidance** - Code and package Agent Skills route exact
  source comparisons to stable `githits code diff`, disclose repository-wide
  package comparisons and bounded evidence, and supplement upgrade review when
  release notes are uninformative. Onboarding guidance explains automatic local
  MCP skill refresh and its opt-outs.

### Fixed

- **Exact site wait outcomes** - CLI and MCP list JSON preserve `FAILED` and
  `SUPERSEDED` alongside the four existing outcomes by selecting the additive
  backend `status` field as `outcome`; deploy that field to dev and production
  before publishing either client artifact, while older clients remain
  supported without a forced upgrade.

- **Use repository snapshots while HEAD indexes** - CLI and MCP search text
  shows the served commit and historical indexing ref, offers a pinned read
  before optional waiting for updated results, and directs ended searches to a
  new search instead of polling a stored reference. JSON and explicit wait
  options are unchanged.

- **GitHits-first agent guidance** - Guided `githits init` now explicitly
  directs agents to use GitHits first when looking up OSS code, docs, examples,
  packages, or dependencies, read the routing skill before external lookups,
  and use other sources when GitHits is unavailable or insufficient. Rerun
  guided setup for the intended agents to update an existing managed
  instruction block.

## [@githits/mcp 0.26.0] - 2026-10-05

Pre-1.0 minor release with a breaking provider API change: custom MCP service
providers must implement `codeDiff` on `codeNavigationService`. The built-in
client already implements it.

### Added

- **Stable source diff** - Make `githits code diff` and public MCP `code_diff`
  available by default, with repository-wide scope guidance, stable smoke/eval
  coverage, and bounded patch evidence. Custom MCP service providers must
  implement `codeDiff` on `codeNavigationService`; the built-in client already
  does. Hosted availability follows adoption and deployment of the released MCP
  package.

### Fixed

- **Exact site wait outcomes** - CLI and MCP list JSON preserve `FAILED` and
  `SUPERSEDED` alongside the four existing outcomes by selecting the additive
  backend `status` field as `outcome`; deploy that field to dev and production
  before publishing either client artifact, while older clients remain
  supported without a forced upgrade.

- **Use repository snapshots while HEAD indexes** - CLI and MCP search text
  shows the served commit and historical indexing ref, offers a pinned read
  before optional waiting for updated results, and directs ended searches to a
  new search instead of polling a stored reference. JSON and explicit wait
  options are unchanged.

Before publishing either package, deploy the additive site-wait `status` field
to dev and production. Hosted clients receive these changes after adoption and
deployment of `@githits/mcp@0.26.0` by `remote-mcp`.

## [githits 0.25.1] - 2026-10-01

### Added

- **Explicit request session identifiers** - Set `GITHITS_SESSION_ID` to an
  identifier matching `[A-Za-z0-9_-]{1,64}` to override terminal detection in
  CLI and local MCP request headers. Valid identifiers are forwarded unchanged
  without hashing; invalid values fail local MCP startup and CLI requests with
  a configuration error. Unset the variable to retain hashed automatic detection.

## [@githits/mcp 0.25.1] - 2026-10-01

### Added

- **Explicit request session identifiers** - The `@githits/mcp/client` header
  builder honors `GITHITS_SESSION_ID` matching `[A-Za-z0-9_-]{1,64}`, forwarding
  valid identifiers unchanged without hashing. Exports `getEnvSessionId` and
  `SessionIdConfigError`; invalid overrides produce non-retryable configuration
  errors. Unset the variable to retain hashed automatic detection.

Hosted clients receive these changes after adoption and deployment by
`remote-mcp`; local environment variables do not configure hosted connections.

## [githits 0.25.0] - 2026-10-01

Minor release: replaces local MCP `code_grep` with unified source and
hosted-documentation `grep`; the legacy `githits code grep` CLI remains available.

### Changed

- **Unified MCP grep** - Replace `code_grep` with mixed source-and-documentation
  `grep`. New requests use ordered `targets: [{ target, corpus?,
  path_selectors? }]` and a required `pattern` instead of one `target` and an
  optional `pattern`. Per-target `exact`/`prefix`/`glob` selectors replace
  legacy `path`, `path_prefix`, `globs`, and `extensions` arguments.
  Defaults change from literal to RE2 regex, case-insensitive to case-sensitive
  (`ignore_case: true` opts in), and 50 to 100 matches per page. Replace
  `case_sensitive` with inverse `ignore_case`; `pattern_type: "literal"` opts
  into literal matching. Grep now covers all indexed repository files and
  package-selected hosted docs by default; context remains zero, and
  preparation wait changes from 30 seconds to zero. `context_lines` becomes
  independent `context_lines_before` and `context_lines_after` controls, and
  context above 10 is rejected instead of clamped. To replace
  `exclude_doc_files`, set a target's `corpus` to `source` for repository files;
  package-selected hosted docs remain included independently.
  `wait_timeout_ms` remains available for explicit preparation waits. MCP no
  longer accepts per-file limits, test exclusions, or symbol
  fields. The legacy `githits code grep` CLI remains available.
  The public smoke helper now exercises `grep`, and request-scoped MCP providers
  must supply `grepService`; `remote-mcp` must migrate its provider and helper
  use before adopting this package version.

Hosted clients receive these changes after `@githits/mcp@0.25.0` adoption
and deployment by `remote-mcp`.

## [@githits/mcp 0.25.0] - 2026-10-01

Minor release: replaces `code_grep` with unified source and hosted-documentation
`grep` and requires hosts to provide `McpToolServices.grepService`.

### Changed

- **Unified MCP grep** - Replace `code_grep` with mixed source-and-documentation
  `grep`. New requests use ordered `targets: [{ target, corpus?,
  path_selectors? }]` and a required `pattern` instead of one `target` and an
  optional `pattern`. Per-target `exact`/`prefix`/`glob` selectors replace
  legacy `path`, `path_prefix`, `globs`, and `extensions` arguments.
  Defaults change from literal to RE2 regex, case-insensitive to case-sensitive
  (`ignore_case: true` opts in), and 50 to 100 matches per page. Replace
  `case_sensitive` with inverse `ignore_case`; `pattern_type: "literal"` opts
  into literal matching. Grep now covers all indexed repository files and
  package-selected hosted docs by default; context remains zero, and
  preparation wait changes from 30 seconds to zero. `context_lines` becomes
  independent `context_lines_before` and `context_lines_after` controls, and
  context above 10 is rejected instead of clamped. To replace
  `exclude_doc_files`, set a target's `corpus` to `source` for repository files;
  package-selected hosted docs remain included independently.
  `wait_timeout_ms` remains available for explicit preparation waits. MCP no
  longer accepts per-file limits, test exclusions, or symbol
  fields. The legacy `githits code grep` CLI remains available.
  The public smoke helper now exercises `grep`, and request-scoped MCP providers
  must supply `grepService`; `remote-mcp` must migrate its provider and helper
  use before adopting this package version.
- **Public grep client API** - Export `GrepServiceImpl`, grep request/result types,
  and typed grep errors from `@githits/mcp/client` for host service composition.

Hosted clients receive these changes after adoption and deployment by
`remote-mcp`.

## [githits 0.24.0] - 2026-09-30

Minor release: adds unified CLI grep and MCP listing, and improves exact read
follow-ups across search, listing, and research results.

### Added

- **Unified grep CLI** - Add `githits grep` across ordered package, repository and hosted documentation targets, defaulting to regex, case-sensitive matching and zero context, with `-F`, `-i`, rg-style `-s`, exact read actions and explicit partial coverage, including retained unvisited scopes and cursor continuation. Legacy CLI `code grep` and MCP `code_grep` remain available pending the MCP migration.

### Changed

- **Unified MCP inventory browsing** - Replace the callable `code_files` and `docs_list` tools with one `list` tool for package, repository, and explicit site inventories. Its description retains both retired names for stale tool searches; legacy grouped CLI commands remain available. MCP hosts must provide `McpToolServices.listService`, and custom endpoints must implement `Query.list`. Default text includes the opaque `after` continuation when more entries are available.
- **Claude plugin metadata** - Add the GitHits display name, publisher contact email, and publisher website to the generated Claude plugin manifest.
- **Backend-owned read actions** - Search/status and inventory listings emit canonical read commands using backend-selected targets, paths, selectors and bounds, preserving producer attribution and existing JSON shapes and caps. CLI commands safely handle dash-leading filenames; capped MCP continuations retain the whole remaining selection and served revision. Additive SDK metadata preserves custom-provider compatibility, and agent guidance tells callers to replay complete actions. Production descriptor support gates publication; the stable MCP guide and exact public skill copy ship in this release.
- **Grouped grep output** - Group unified CLI grep matches by file or page with aligned line numbers, native match highlighting and numbered copyable file/page locators and one source summary. Remove repeated rows, read footers and routine status scaffolding while retaining coverage warnings, every distinct evidence window and lossless JSON.
- **Compact search results** - Omit repeated per-hit read commands from CLI and MCP search text; headers remain usable for reads and JSON retains exact follow-up actions.

### Fixed

- **Source listing filters** - CLI and MCP `list` accept language and file-type names regardless of casing. Clarify classification filters and extension globs, and distinguish full page URLs from site target/path reads in agent guidance.
- **Leading-slash site selectors** - CLI and local MCP `list` accept one leading `/` in a site path and keep it within the required target's scope; `/` alone browses that target's root. Source paths and backend-authored read actions remain unchanged.
- **Backend-owned Research display** - Experimental CLI and local MCP Research display the API's complete Markdown, allowing answer sections and citations to evolve without client releases. JSON preserves the minimal `display_markdown` envelope and optional IDs. Requires the coordinated backend update; replaces the old structured answer/source JSON contract. Transport limits, error handling, and terminal sanitization remain intact.
- **Site directory paths** - Fix CLI list text losing the first directory component or printing repeated `/` entries, and keep descendant-site headers compatible with emitted relative paths. Correct CLI and MCP read-path guidance while preserving exact read/browse actions.

Hosted clients receive MCP changes after `@githits/mcp@0.24.0` adoption and
deployment by `remote-mcp`.

## [@githits/mcp 0.24.0] - 2026-09-30

Minor release: unifies MCP inventory browsing and improves exact read follow-ups.

### Changed

- **Unified MCP inventory browsing** - Replace the callable `code_files` and `docs_list` tools with one `list` tool for package, repository, and explicit site inventories. Its description retains both retired names for stale tool searches. Hosts must provide `McpToolServices.listService`; `ListService` and `ListServiceImpl` are exported from `@githits/mcp/client`. Custom endpoints must implement `Query.list`. Default text includes the opaque `after` continuation when more entries are available.
- **Backend-owned read actions** - MCP search/status and `list` emit backend-selected read targets, paths, selectors and bounds. Capped continuations retain the whole remaining selection and served revision; JSON shapes and caps remain stable. Additive SDK metadata preserves custom-provider compatibility, and the stable MCP guide tells agents to replay complete actions. Production descriptor support gates publication.
- **Compact search results** - Omit repeated per-hit read commands from MCP search text; headers remain usable for reads and JSON retains exact follow-up actions.

### Fixed

- **Source listing filters** - MCP `list` accepts language and file-type names regardless of casing. Clarify classification filters and extension globs, and distinguish full page URLs from site target/path reads in agent guidance.
- **Leading-slash site selectors** - MCP `list` accepts one leading `/` in a site path and keeps it within the required target's scope; `/` alone browses that target's root. Backend-authored read actions remain unchanged.
- **Site directory paths** - Correct MCP read-path guidance for descendant sites while preserving exact read/browse actions.

Hosted clients receive these changes after adoption and deployment by
`remote-mcp`.

## [githits 0.23.0] - 2026-09-28

Minor release: adds unified CLI inventories and site-page reads, adopts v31
search evidence, and selects development services with `GITHITS_ENV`.

### Changed

- **Update public CLI skills for this release** - Route inventory discovery to `githits list`, document site-page reads and opaque-cursor paging, remove retired search JSON claims, and explain development login selection. MCP guidance retains the existing `code_files` and `docs_list` catalog.
- **Service environment presets** - `GITHITS_ENV=dev` selects development MCP, REST, OSS, and CLI accounts defaults; unset, blank, or `prod` selects production. URL overrides remain independent. The production OSS default is now `https://oss.githits.dev`. Development uses a separate MCP login namespace; run login with the same environment. `doctor` reports the selected environment or invalid selector, and local recovery commands remain available with malformed network settings. This does not reconfigure hosted MCP or plugin endpoints.
- **GPT-6 Luna agent evals** - Use GPT-6 Luna for new local and PR eval runs, with its current rate card while retaining historical GPT-5.6 Luna metrics.
- **Unified CLI listing and site reads** - `githits list <target> [paths...]` browses package, repository, and explicit documentation-site inventories with path/glob selectors, recursive traversal, filters, opaque-cursor paging, direct `read` guidance, paths-only `--silent` output, and lossless JSON. CLI and local MCP `read` accept emitted `site:` targets plus host-relative page paths. `githits code files` is deprecated in help; grouped command execution remains available. The MCP catalog retains `code_files` and `docs_list`.
- **Direct exact-file reads** - Compact `githits read` file requests now use the unified typed read operation while preserving CLI ranges, output identity, and file recovery guidance. Custom OSS endpoints must implement `Query.read`; the new inventory command requires `Query.list`.

### Removed

- **Remove legacy Discovery hit fields** - Search and search status no longer select or emit `summary`, `highlights.summary`, hit `contentSafety`, or `repositoryEvidence.focusedSource`. JSON consumers must use v31 repository evidence (`matchedSource`, indexed-field provenance, and semantic context) and `documentationPreview`. Text shows proven repository source, navigation candidates, and crawled documentation previews without legacy summary hydration.
- **Remove the `PKGSEER_URL` alias** - `PKGSEER_URL` no longer configures the OSS backend or passes through eval launches; move custom OSS endpoint values to the existing `GITHITS_CODE_NAV_URL`. This applies to the CLI, local MCP, and consumers of `@githits/mcp/client` URL getters; it does not change hosted MCP configuration.

### Fixed

- **Label advisory applicability in text** - CLI `pkg vulns` and MCP `pkg_vulns` mark each advisory as affecting the inspected version or historical when the service supplies that status, so mixed-scope output does not make fixed critical advisories appear active. JSON retains the existing lossless status fields.
- **Count unified CLI calls in agent evals** - Recognize top-level `githits list` and `githits read` in captured shell events so new eval metrics and MCP CLI-fallback validation include those operations; historical artifacts are unchanged. Document private token injection from the existing host login for authenticated isolated evals.
- **Claude plugin listing metadata and packaged icon** - Add the approved Pulse monogram icon and privacy-policy link to the generated Claude manifest, and ship the referenced SVG in npm packages.
- **Consistent package-addressed repo docs** - Search displays package-attributed repository documentation with the served package target and target-relative path and line range, matching repo code headers; generated unified-read follow-ups use the same package addressing while JSON retains snapshot provenance.

Hosted clients receive MCP tool changes after `@githits/mcp@0.23.0` adoption
and deployment by `remote-mcp`. Local environment selection does not change
hosted configuration.

## [@githits/mcp 0.23.0] - 2026-09-28

Minor release: adds site-page reads, adopts v31 search evidence, and updates
public client URL configuration.

### Changed

- **Client service environment presets** - `@githits/mcp/client` URL getters accept an optional environment object and select production or development defaults through `GITHITS_ENV=prod|dev`. Unset or blank selects production; existing URL overrides remain independent. The production OSS default is now `https://oss.githits.dev`. This affects hosts using these getters and does not reconfigure separately managed hosted endpoints.
- **Site-page reads** - MCP `read` accepts an emitted `site:` target plus a host-relative page `path`, with optional heading selection. The MCP inventory catalog remains `code_files` and `docs_list`; unified MCP `list` is a later increment.

### Removed

- **Remove legacy Discovery hit fields** - Search and search status no longer select or emit `summary`, `highlights.summary`, hit `contentSafety`, or `repositoryEvidence.focusedSource`. JSON consumers must use v31 repository evidence (`matchedSource`, indexed-field provenance, and semantic context) and `documentationPreview`. Text shows proven repository source, navigation candidates, and crawled documentation previews without legacy summary hydration.
- **Remove the `PKGSEER_URL` alias** - Consumers of `@githits/mcp/client` URL getters must move custom OSS endpoint values to `GITHITS_CODE_NAV_URL`; `PKGSEER_URL` is ignored.

### Fixed

- **Label advisory applicability in text** - CLI `pkg vulns` and MCP `pkg_vulns` mark each advisory as affecting the inspected version or historical when the service supplies that status, so mixed-scope output does not make fixed critical advisories appear active. JSON retains the existing lossless status fields.
- **Repository-page smoke checks** - The public MCP smoke helper now validates repository-page reads as indexed files with snapshot identity, matching the current backend result.
- **Consistent package-addressed repo docs** - Search displays package-attributed repository documentation with the served package target and target-relative path and line range, matching repo code headers; generated unified-read follow-ups use the same package addressing while JSON retains snapshot provenance.

Hosted clients receive MCP tool changes after `@githits/mcp@0.23.0` adoption
and deployment by `remote-mcp`. Local environment selection does not change
hosted configuration.

## [githits 0.22.1] - 2026-09-25

Patch release: adds compact code-symbol reads to the CLI and local MCP server.

### Added

- **Compact code-symbol reads** - Read package and repository symbols with `target#symbol` and an optional exact path. The backend's unified result chooses code or documentation presentation, preserving HTTP(S) documentation fragments and emitted repository page IDs. `@githits/mcp@0.22.0` already includes this MCP behavior; hosted clients still require adoption and deployment by `remote-mcp`.

### Fixed

- **Protect root release tag provenance** - The release workflow creates the root tag before npm publication, so a failed release can resume at its original source commit. It stops if a published version has no tag instead of tagging a later main commit.
- **Keep package builds deterministic** - Root and MCP builds clean their output directories before bundling, preventing an intermittent missing-file failure during release validation.

## [githits 0.22.0] - 2026-09-23

Minor release: adds selector reads and renames the experimental research entrypoints.

### Added

- **Selector reads** - `githits read --selector` and local MCP `read` with `selector` read documentation headings and indexed code symbols. Ambiguous, missing, and unsupported-snapshot symbol selections return typed outcomes with recovery guidance.

### Changed

- **Rename experimental research entrypoints** - The local MCP tool is now `research`; the CLI uses `githits research` and retains `githits ask` as an alias. Both CLI spellings now emit `command.research` telemetry instead of `command.ask`. Local MCP clients using `ask` must switch to `research` when experimental tools are enabled.

### Fixed

- **Clarify candidate code search hits** - CLI and local MCP text search show bounded inspection windows, visible identifier-query fragments, and known enclosing declarations in candidate headers, without presenting fallback summaries as verified source matches.
- **Keep server error pages out of CLI and local MCP errors** - GraphQL HTTP errors retain status and safe JSON details without displaying HTML or plain-text response bodies.

## [@githits/mcp 0.22.0] - 2026-09-23

Minor release: adds selector reads to the public MCP `read` tool.

### Added

- **Selector reads** - MCP `read` accepts `selector` for documentation headings and indexed code symbols, including typed ambiguity, miss, and unsupported-snapshot outcomes. Hosted clients receive this after `@githits/mcp` adoption and deployment by `remote-mcp`.

### Fixed

- **Clarify candidate code search hits** - MCP text search shows bounded inspection windows, visible identifier-query fragments, and known enclosing declarations in candidate headers, without presenting fallback summaries as verified source matches.
- **Keep server error pages out of MCP errors** - GraphQL HTTP errors retain status and safe JSON details without displaying HTML or plain-text response bodies.

## [githits 0.21.0] - 2026-09-22

Minor release: makes package changelog lookup package-only and adopts compact
targets for its MCP and CLI surfaces.

### Changed

- **Package-only changelog targets** - MCP `pkg_changelog` replaces `registry`, `package_name`, `repo_url`, `git_ref`, `from_version`, and `to_version` with one required `target` (`npm:express`, `npm:express@5.2.1`, or `npm:express@4.21.2..5.2.1`). CLI drops `--repo-url` and `--git-ref`, accepts the same package forms, and keeps `--from`/`--to` as package range flags. Exact pins return one selected release or `VERSION_NOT_FOUND`; empty timeline selections succeed instead of becoming `NOT_FOUND`.
- **Clarify compact targets** - Agent guidance, CLI help, and MCP target schemas now explain suffix omission for latest-package/default-branch selection, distinguish package-subpath scope from full-repository scope, and state where changelog `limit` is accepted or rejected.

MCP callers must refresh tool discovery and migrate `pkg_changelog` calls to
the required compact `target`. CLI users must replace repository changelog
lookups with package targets. Hosted clients receive these changes only after
`@githits/mcp` adoption and deployment by `remote-mcp`.

## [@githits/mcp 0.21.0] - 2026-09-22

Minor release: makes package changelog lookup package-only and adopts its
compact target schema.

### Changed

- **Package-only changelog targets** - MCP `pkg_changelog` replaces `registry`, `package_name`, `repo_url`, `git_ref`, `from_version`, and `to_version` with one required `target` (`npm:express`, `npm:express@5.2.1`, or `npm:express@4.21.2..5.2.1`). CLI drops `--repo-url` and `--git-ref`, accepts the same package forms, and keeps `--from`/`--to` as package range flags. Exact pins return one selected release or `VERSION_NOT_FOUND`; empty timeline selections succeed instead of becoming `NOT_FOUND`.
- **Clarify compact targets** - Agent guidance, CLI help, and MCP target schemas now explain suffix omission for latest-package/default-branch selection, distinguish package-subpath scope from full-repository scope, and state where changelog `limit` is accepted or rejected.

MCP callers must refresh tool discovery and migrate `pkg_changelog` calls to
the required compact `target`. Hosted clients receive these changes only after
package adoption and deployment by `remote-mcp`.

## [githits 0.20.0] - 2026-09-18

Minor release: adopts compact canonical targets across four MCP package tools.

### Added

- **OpenRouter Codex model trials** - Explicit main model config and prompt-based JSON reporting enable isolated caller-selected OpenRouter workload/suite runs with truthful model identity and credential redaction; the trusted generic OpenRouter PR label and an explicitly committed candidate config select the shared full main matrix and aggregate Braintrust export while Luna remains the default.

### Changed

- **Compact package tool targets** - MCP `docs_list`, `pkg_info`, `pkg_vulns`, and `pkg_deps` replace `registry`, `package_name`, and `version` inputs with string `target` (for example `npm:express@5.2.1`); `pkg_info` requires an unpinned latest-only target. CLI syntax, filters, and service requests are unchanged; output is unchanged except that `docs_list` retry hints use the new target syntax. `pkg_changelog` and `pkg_upgrade_review` retain their structured inputs.
- **Compact agent instructions** - Centralize shared policy in the routing guide and skills, retain selected-tool call essentials and original format/safety reminders, and make catalog selection sentences complete within 79 characters. Clarify changelog upper caps and dependency graph opt-ins without changing runtime behavior. Hosted MCP clients require the next MCP package release and server adoption; bootstrap remains guidance, not enforcement.

### Fixed

- **Agent eval timeout reporting** - Keep awaited subprocess cleanup alive so a final workload timeout cannot make Bun exit successfully before failed-run and suite reports are written.
- **Keep hosted documentation follow-ups stable across publications** - Automatic search follow-ups now reuse mutable hosted page URLs or exact emitted fragments without stale search line bounds, while repository-document snapshots and explicit read ranges remain unchanged.

MCP callers must refresh tool discovery and migrate the four changed package
tool call shapes after updating. Hosted clients receive these changes only
after `@githits/mcp` adoption and deployment by `remote-mcp`.

## [@githits/mcp 0.20.0] - 2026-09-18

Minor release: adopts compact canonical targets across four MCP package tools.

### Changed

- **Compact package tool targets** - MCP `docs_list`, `pkg_info`, `pkg_vulns`, and `pkg_deps` replace `registry`, `package_name`, and `version` inputs with string `target` (for example `npm:express@5.2.1`); `pkg_info` requires an unpinned latest-only target. CLI syntax, filters, and service requests are unchanged; output is unchanged except that `docs_list` retry hints use the new target syntax. `pkg_changelog` and `pkg_upgrade_review` retain their structured inputs.
- **Compact agent instructions** - Centralize shared policy in the routing guide and skills, retain selected-tool call essentials and original format/safety reminders, and make catalog selection sentences complete within 79 characters. Clarify changelog upper caps and dependency graph opt-ins without changing runtime behavior. Hosted MCP clients require the next MCP package release and server adoption; bootstrap remains guidance, not enforcement.

### Fixed

- **Keep hosted documentation follow-ups stable across publications** - Automatic search follow-ups now reuse mutable hosted page URLs or exact emitted fragments without stale search line bounds, while repository-document snapshots and explicit read ranges remain unchanged.

MCP callers must refresh tool discovery and migrate the four changed package
tool call shapes after updating. Hosted clients receive these changes only
after package adoption and deployment by `remote-mcp`.

## [githits 0.19.0] - 2026-09-16

### Removed

- **Remove language discovery** - MCP `search_language` and `githits languages` are gone. Pass a language to `get_example` / `githits example --lang`, or omit it to infer. If GitHits cannot match the language, the error lists alternatives to retry with. Callers of `GitHitsService.getLanguages` / `searchLanguages` must migrate.

MCP callers must refresh tool discovery after updating. Hosted clients receive
these changes only after `@githits/mcp` adoption and deployment by `remote-mcp`.

## [@githits/mcp 0.19.0] - 2026-09-16

### Removed

- **Remove language discovery** - MCP `search_language` is gone. Pass a language to `get_example`, or omit it to infer. If GitHits cannot match the language, the error lists alternatives to retry with. Callers of `GitHitsService.getLanguages` / `searchLanguages` must migrate.

MCP callers must refresh tool discovery after updating. Hosted clients receive
these changes only after `@githits/mcp` adoption and deployment by `remote-mcp`.

## [githits 0.18.0] - 2026-09-16

### Changed

- **Use compact MCP targets** - `search`, `code_files`, `code_grep`, and experimental `code_diff` now require target strings: migrate `{registry:"npm",package_name:"express",version:"5.2.1"}` to `"npm:express@5.2.1"`, `{repo_url:"https://github.com/expressjs/express",git_ref:"main"}` to `"github:expressjs/express@main"`, and search `{site:"https://expressjs.com/"}` to `"site:expressjs.com"`; CLI syntax is unchanged.
- **Unify compact reads** - Compact reads now use backend `Query.read`; deprecated reads and `--repo-url` compatibility paths remain on legacy roots so migration usage stays observable. `McpToolServices.readService` is now required, with `ReadService` and `ReadServiceImpl` exported from `@githits/mcp/client` for hosts. Custom `GITHITS_CODE_NAV_URL` or `PKGSEER_URL` endpoints must implement `Query.read` for compact reads.
- **Separate repository revisions from fragments** - Repository targets now use `provider:path@ref`, preserve later `@` characters inside refs, and reject legacy `#ref` input with the exact canonical replacement. Package `registry:name@version` targets and documentation fragments remain unchanged.
- **Use inline MCP search qualifiers** - Move `category`, `kind`, `path_prefix`, `file_intent`, `name`, and `language` into `query` as `category:callable`, `kind:function`, `path:lib/`, `intent:production`, `name:Router`, and `lang:typescript`; CLI flags, `public_only`, results, and continuation behavior are unchanged.

MCP callers must refresh tool discovery after updating. Hosted clients receive
these changes only after `@githits/mcp` adoption and deployment by `remote-mcp`;
custom hosts must supply the newly required `readService`.

## [@githits/mcp 0.18.0] - 2026-09-16

### Changed

- **Use compact MCP targets** - `search`, `code_files`, `code_grep`, and experimental `code_diff` now require target strings: migrate `{registry:"npm",package_name:"express",version:"5.2.1"}` to `"npm:express@5.2.1"`, `{repo_url:"https://github.com/expressjs/express",git_ref:"main"}` to `"github:expressjs/express@main"`, and search `{site:"https://expressjs.com/"}` to `"site:expressjs.com"`; CLI syntax is unchanged.
- **Unify compact reads** - Compact reads now use backend `Query.read`; deprecated reads and `--repo-url` compatibility paths remain on legacy roots so migration usage stays observable. `McpToolServices.readService` is now required, with `ReadService` and `ReadServiceImpl` exported from `@githits/mcp/client` for hosts. Custom `GITHITS_CODE_NAV_URL` or `PKGSEER_URL` endpoints must implement `Query.read` for compact reads.
- **Separate repository revisions from fragments** - Repository targets now use `provider:path@ref`, preserve later `@` characters inside refs, and reject legacy `#ref` input with the exact canonical replacement. Package `registry:name@version` targets and documentation fragments remain unchanged.
- **Use inline MCP search qualifiers** - Move `category`, `kind`, `path_prefix`, `file_intent`, `name`, and `language` into `query` as `category:callable`, `kind:function`, `path:lib/`, `intent:production`, `name:Router`, and `lang:typescript`; CLI flags, `public_only`, results, and continuation behavior are unchanged.

MCP callers must refresh tool discovery after updating. Hosted clients receive
these changes only after `@githits/mcp` adoption and deployment by `remote-mcp`;
custom hosts must supply the newly required `readService`.

## [githits 0.17.1] - 2026-09-14

### Fixed

- **Public-evidence tool annotations** - Mark public code, documentation, package, search-result, and experimental research tools as open-world while keeping every tool read-only and non-destructive; static guidance and language lookup remain closed-world. Clients with open-world restrictions can now filter these evidence tools. Refresh tool discovery after updating; hosted clients require MCP package adoption and deployment. The published MCP smoke helper also rejects incorrect or missing domain and non-destructive annotations.

## [@githits/mcp 0.17.1] - 2026-09-14

### Fixed

- **Public-evidence tool annotations** - Mark public code, documentation, package, and search-result tools as open-world while keeping every tool read-only and non-destructive; static guidance and language lookup remain closed-world. Clients with open-world restrictions can now filter these evidence tools. Refresh tool discovery after updating; hosted clients require MCP package adoption and deployment. The published MCP smoke helper also rejects incorrect or missing domain and non-destructive annotations.

## [githits 0.17.0] - 2026-09-14

Minor release: unifies code and documentation reading and adopts backend indexing
estimates for longer discovery waits.

### Changed

- **Estimate-aware discovery waits** - Preserve indexing timing evidence in search/status JSON and use it for shared CLI/MCP follow-up suggestions, with discovery waits up to 120 seconds, matching HTTP deadlines and MCP cancellation; defaults remain unchanged when ranges are unavailable. Requires backend estimate/extended-wait support on all production serving nodes and verified proxy/MCP caller timeout allowances before release/adoption.
- **Unified reading** - Replace MCP `code_read` and `docs_read` with `read`, using a compact target and optional file path; preserve documentation fragments and code indexing waits, translate Ask citations, and add `githits read` while retaining deprecated CLI aliases. MCP callers must rediscover the catalog; hosted clients receive the change after package adoption and deployment.

### Fixed

- **Copyable file-list targets** - Render the served repository commit in MCP `code_files` headers instead of treating a Git SHA as a package version, so the displayed target can be passed directly to `read`.
- **Copyable repository documentation targets** - Show the backend's repo-doc read locator and separate line bounds in search text, matching the existing JSON follow-up and avoiding invented package/path locators.

## [@githits/mcp 0.17.0] - 2026-09-14

Minor release: replaces the two reader tools with one unified `read` tool and
adopts backend indexing estimates for longer discovery waits.

### Changed

- **Estimate-aware discovery waits** - Preserve indexing timing evidence in search/status JSON and use it for shared CLI/MCP follow-up suggestions, with discovery waits up to 120 seconds, matching HTTP deadlines and MCP cancellation; defaults remain unchanged when ranges are unavailable. Requires backend estimate/extended-wait support on all production serving nodes and verified proxy/MCP caller timeout allowances before release/adoption.
- **Unified reading** - Replace MCP `code_read` and `docs_read` with `read`, using a compact target and optional file path; preserve documentation fragments and code indexing waits, translate Ask citations, and add `githits read` while retaining deprecated CLI aliases. MCP callers must rediscover the catalog; hosted clients receive the change after package adoption and deployment.

### Fixed

- **Copyable file-list targets** - Render the served repository commit in MCP `code_files` headers instead of treating a Git SHA as a package version, so the displayed target can be passed directly to `read`.
- **Copyable repository documentation targets** - Show the backend's repo-doc read locator and separate line bounds in search text, matching the existing JSON follow-up and avoiding invented package/path locators.

## [githits 0.16.2] - 2026-09-11

### Changed

- **Compact wait guidance** - Move repeated MCP wait and indexing-recovery guidance into the shared `quick_start` and `githits-mcp` skill, and shorten wait parameter descriptions to units and bounds derived from shared constants. The next CLI and MCP releases carry the updated guidance.
- **Longer default indexing wait** - Increase the shared CLI and MCP search, search-status, and code-navigation wait from 20 to 30 seconds to allow more time for indexing and metadata fetches before returning progress. Explicit wait overrides and the 60-second maximum remain unchanged.
- **Read exact documentation sections and ranges** - Search now emits indexed fragments as ready-to-read targets, while `docs read` and `docs_read` resolve them without synthetic bounds, preserve absolute page coordinates, and keep unresolved sections distinct from missing pages; deploy the compatible backend schema before releasing this client.
- **Ask follow-up scope** - Explain how to change project, version, or topic in an existing thread and keep the thread when clarifying a failed lookup.
- **Prefer token-efficient MCP text output** - Keep model-visible results in text and reserve JSON for direct host-side field handling or fields absent from text, not ordinary MCP or TypeScript invocation.

### Fixed

- **Search path-prefix validation** - Reject path prefixes locally when no code search source is selected, and correct CLI/MCP guidance to explain that documentation and symbol searches do not support this filter.
- **Ask guidance** - Remove the instruction to report defects using an Ask run ID because no such reporting action is available.
- **Local evaluation cleanup** - Wait for both target preflights before returning a setup failure, preventing Windows cleanup from racing an outstanding Git subprocess.

## [@githits/mcp 0.16.2] - 2026-09-11

### Changed

- **Compact wait guidance** - Move repeated MCP wait and indexing-recovery guidance into the shared `quick_start` and `githits-mcp` skill, and shorten wait parameter descriptions to units and bounds derived from shared constants. The next CLI and MCP releases carry the updated guidance.
- **Longer default indexing wait** - Increase the shared CLI and MCP search, search-status, and code-navigation wait from 20 to 30 seconds to allow more time for indexing and metadata fetches before returning progress. Explicit wait overrides and the 60-second maximum remain unchanged.
- **Read exact documentation sections and ranges** - Search now emits indexed fragments as ready-to-read targets, while `docs read` and `docs_read` resolve them without synthetic bounds, preserve absolute page coordinates, and keep unresolved sections distinct from missing pages; deploy the compatible backend schema before releasing this client.
- **Ask follow-up scope** - Explain how to change project, version, or topic in an existing thread and keep the thread when clarifying a failed lookup.
- **Prefer token-efficient MCP text output** - Keep model-visible results in text and reserve JSON for direct host-side field handling or fields absent from text, not ordinary MCP or TypeScript invocation.

### Fixed

- **Search path-prefix validation** - Reject path prefixes locally when no code search source is selected, and correct CLI/MCP guidance to explain that documentation and symbol searches do not support this filter.
- **Ask guidance** - Remove the instruction to report defects using an Ask run ID because no such reporting action is available.

## [githits 0.16.1] - 2026-09-10

Patch release: routes agents through a smaller self-contained MCP guide and
accepts oversized grep context requests by clamping them to the supported range.

### Added

- **Reproducible agent context measurements** - Add offline content
  inventory/replay, request-usage extraction, a production-schema fixture
  server, and documented Codex/Claude discovery and routing-format experiments
  without changing published guidance or runtime behavior.
- **Skill-bearing PR eval coverage** - Include the existing full-guidance
  scenario in agent-eval CI and Braintrust exports so canonical MCP skill
  changes are measured alongside descriptor-only scenarios.

### Changed

- **Routing guidance before tool discovery** - Make the self-contained MCP
  skill and quick-start guide lead with question-to-tool routing, defer argument
  details to the selected tool, and preserve public-source scope, citations, and
  untrusted-content rules.

### Fixed

- **Grep oversized context without a retry** - Clamp nonnegative integer context
  requests to 10 lines per side, preserve asymmetric overrides, and return
  requested/effective values in JSON with an actionable text notice. Direct
  larger source windows to `code_read` instead of repeating grep.

Hosted MCP users receive the routing and grep changes after the remote server
adopts `@githits/mcp@0.16.1` and deploys.

## [@githits/mcp 0.16.1] - 2026-09-10

Patch release: improves evidence-tool routing and handles oversized grep context
requests without requiring a retry.

### Changed

- **Routing guidance before tool discovery** - Make the self-contained MCP
  skill and quick-start guide lead with question-to-tool routing, defer argument
  details to the selected tool, and preserve public-source scope, citations, and
  untrusted-content rules.

### Fixed

- **Grep oversized context without a retry** - Clamp nonnegative integer context
  requests to 10 lines per side, preserve asymmetric overrides, and return
  requested/effective values in JSON with an actionable text notice. Direct
  larger source windows to `code_read` instead of repeating grep.

Hosted clients receive these changes after the remote server adopts
`@githits/mcp@0.16.1` and deploys.

## [githits 0.16.0] - 2026-09-10

Minor release: removes feedback (breaking change) and marks all remaining MCP
information tools read-only. Packaged skills match the smaller tool catalog.

### Changed

- **Read-only information tools** - All remaining MCP tools advertise
  `readOnlyHint: true`, including local experimental Ask. Internal result
  storage, preparation, and research-thread behavior remain unchanged.

### Removed

- **Feedback submission** - Remove the MCP `feedback` tool and `githits feedback`
  command. Remove feedback instructions; existing
  `experimental.report_tool_issues` config keys are ignored. Remove feedback
  calls from integrations and refresh MCP tool discovery after updating.

### Fixed

- **Actionable Ask target errors** - CLI and local MCP Ask preserve validated
  server diagnostics and recovery guidance, including unfamiliar diagnostic
  codes and reasons. Diagnostic codes and reasons can evolve without a client
  update. Legacy or malformed responses receive actionable fallback text.
- **Public skill guidance** - Remove CLI feedback recommendations and the
  onboarding feedback disclosure. Onboarding and recovery preserve the requested
  CLI version, project scope, guidance preference, and separate Cursor
  authentication. This release packages the skill cleanup already merged to main.

Hosted MCP users, including plugins and direct Cursor setup, receive the tool
annotation and feedback changes after the remote server adopts the new MCP
package and deploys.

## [@githits/mcp 0.16.0] - 2026-09-10

Minor release: removes the feedback tool and service API (breaking change).

### Changed

- **Read-only information tools** - All remaining tools advertise
  `readOnlyHint: true`. The public `runMcpSmoke()` helper requires this annotation
  on every advertised tool and rejects catalogs that retain feedback. Internal
  result storage and preparation retain their existing behavior.

### Removed

- **Feedback submission** - Remove the MCP `feedback` tool and `submitFeedback`
  from the public service interface and concrete clients. Remove feedback
  instructions. Consumers must remove calls to the retired API/tool and refresh
  MCP tool discovery after updating.

Hosted clients receive these changes after the remote server adopts
`@githits/mcp@0.16.0` and deploys.

## [githits 0.15.1] - 2026-09-08

Patch release: aligns Ask target clarification across CLI and local MCP and
preserves documentation indexing state.

### Fixed

- **Ask target clarification** - Display resolver candidates with confidence,
  related targets, and evidence metadata when Ask requests a specific target.
  Question-only asks work in both the CLI and local MCP. Requires server support;
  answered responses and explicit-target behavior remain unchanged.
- **Documentation indexing state** - `docs list` distinguishes active
  preparation from terminal empty results and retains provisional pages with
  exact lifecycle state in JSON.

## [@githits/mcp 0.15.1] - 2026-09-08

Patch release: preserves documentation indexing state.

### Fixed

- **Documentation indexing state** - `docs_list` distinguishes active
  preparation from terminal empty results and retains provisional pages with
  exact lifecycle state in JSON.

Hosted MCP users receive applicable changes after the service rollout.

## [githits 0.15.0] - 2026-09-08

Minor release: adds Codeberg and nested GitLab repository targets and lets
experimental CLI Ask infer a target from a question.

### Added

- **Multi-provider repository targets** - Add explicit `codeberg:owner/repo` and
  nested `gitlab:group/subgroup/project` targets alongside GitHub across search
  and code navigation. Preserve provider identity and exact refs in follow-ups,
  GitHub shorthand/HTTP compatibility, and registry-native Swift/Zig coordinates.
  Bare repository names and unsupported hosts are rejected. Public code, MCP,
  and package guidance now describe the supported target forms.
- **Question-only Ask** - Experimental CLI `githits ask "question"` lets GitHits
  identify a public package or repository from the question. Explicit targets
  and thread follow-ups remain supported.

### Fixed

- **Code navigation authentication** - Recognize backend
  `AUTHENTICATION_REQUIRED` errors and attempt the existing single credential
  refresh, matching package-intelligence behavior while preserving access-denied
  errors.
- **Rejected refresh credentials** - Recognize OAuth and Supabase refresh-token
  and session rejection codes without relying on description wording, clearing
  unchanged rejected tokens while preserving client registration and credentials
  replaced during refresh.
- **On-demand site documentation** - Resolution describes site documentation
  needing preparation as crawled on demand while preserving ordinary on-demand
  search continuation, identity, ordering, and security checks.
- **Release availability checks** - Both npm release pipelines wait for the exact
  package version to become public before downstream publication, and recover
  accepted uploads still undergoing npm scanning when a release job is rerun.

## [@githits/mcp 0.15.0] - 2026-09-08

Minor release: adds Codeberg and nested GitLab repository targets.

### Added

- **Multi-provider repository targets** - Add explicit `codeberg:owner/repo` and
  nested `gitlab:group/subgroup/project` targets alongside GitHub across search
  and code navigation. Preserve provider identity and exact refs in follow-ups,
  GitHub shorthand/HTTP compatibility, and registry-native Swift/Zig coordinates.
  Bare repository names and unsupported hosts are rejected. MCP guidance and
  contextual tool help describe the supported target forms.

### Fixed

- **Code navigation authentication** - Recognize backend
  `AUTHENTICATION_REQUIRED` errors and use the existing authentication handling
  path while preserving access-denied errors.
- **On-demand site documentation** - Resolution describes site documentation
  needing preparation as crawled on demand while preserving ordinary on-demand
  search continuation, identity, ordering, and security checks.

Hosted MCP clients receive these changes after remote-mcp updates this package
and deploys the hosted server.

## [githits 0.14.0] - 2026-09-07

Minor release: changes default search text to authoritative match evidence and
adds opt-in resolved-dependency vulnerability audits and dependency registries.

### Added

- **Expand dependency registry support** - CLI `pkg deps` and MCP `pkg_deps` now accept
  NuGet, Maven, and Packagist alongside the other deployed dependency registries.
- **Discovery match evidence** - Search JSON adds indexed-field provenance,
  authoritative matched source, and crawled-documentation previews. Default search text
  renders path-only matches as compact file headers instead of arbitrary source chunks,
  shows proven source snippets, and uses structural documentation previews. Requires the
  deployed additive v31 producer schema.
- **Audit resolved dependency vulnerabilities** - Add opt-in transitive vulnerability
  evidence to `pkg vulns` and `pkg_vulns` while preserving direct-only defaults and
  applying advisory scope consistently to root and dependency rows.

### Changed

- **Complete CLI vulnerability rows** - CLI compact text now shows every selected direct
  and transitive advisory row; verbose mode adds clearer transitive evidence and JSON
  preserves advisory-wide affected-range and fixed-version fields.

### Fixed

- **Agent eval isolation validation** - Stop treating `rg --files` guidance filename
  globs as guidance content reads, while retaining checks for actual reads in the same
  command.

### Security

- **Sanitize vulnerability terminal text** - Strip hostile terminal control sequences
  from vulnerability display values while preserving lossless JSON evidence.

## [@githits/mcp 0.14.0] - 2026-09-07

Minor release: changes default search text to authoritative match evidence and
adds opt-in resolved-dependency vulnerability audits and dependency registries.

### Added

- **Expand dependency registry support** - `pkg_deps` now accepts NuGet, Maven, and
  Packagist alongside the other deployed dependency registries.
- **Discovery match evidence** - Search JSON adds indexed-field provenance,
  authoritative matched source, and crawled-documentation previews. Default search text
  renders path-only matches as compact file headers instead of arbitrary source chunks,
  shows proven source snippets, and uses structural documentation previews. Requires the
  deployed additive v31 producer schema.
- **Audit resolved dependency vulnerabilities** - Add opt-in transitive vulnerability
  evidence to `pkg vulns` and `pkg_vulns` while preserving direct-only defaults and
  applying advisory scope consistently to root and dependency rows.

### Changed

- **Detailed vulnerability evidence** - Verbose text adds clearer transitive evidence
  and JSON preserves advisory-wide affected-range and fixed-version fields. Compact MCP
  text remains capped; use verbose mode for all selected advisory rows.

### Security

- **Sanitize vulnerability terminal text** - Strip hostile terminal control sequences
  from vulnerability display values while preserving lossless JSON evidence.

Hosted MCP clients receive these changes after remote-mcp updates this package
and deploys the hosted server.

## [githits 0.13.0] - 2026-09-07

Minor release: adds semantic search context and documentation read targets,
simplifies MCP output formats, and replaces legacy `->` upgrade ranges with `..`.

### Added

- **Semantic search context** - Search and search-status show enclosing declarations and
  numbered focused source, with precise attributed read coordinates and additive
  structural evidence in JSON. Requires the backend structural-evidence schema; hosted
  MCP adoption also requires updating and deploying remote-mcp after the package
  release.

### Changed

- **Upgrade-review range syntax** - Accept positional `..` ranges, including scoped
  packages, and remove the legacy `->` delimiter; use `..` for all compact ranges.
- **Read documentation through emitted targets** - Docs list and search now
  retain `docsReadTarget`, stable `pageId`, and provenance `sourceUrl`, prefer
  clickable URL targets in follow-ups, and keep historical ID reads compatible.
- **MCP output formats** - All format-selectable tools now expose only `text` (default)
  and `json`, with guidance to reserve JSON for programmatic follow-up or exact
  structured details. Explicit `text-v1` callers must switch to `text` or omit the
  format parameter; rendering and JSON payloads are unchanged.
- **Text follow-up guidance** - Tool format descriptions, quick_start, and the GitHits
  MCP skill explicitly recommend text for reading and subsequent tool calls, reserving
  JSON for parsing in code or required fields absent from text.

### Fixed

- **Go version compatibility (already shipped in CLI 0.12.1)** - Package
  documentation, dependency, vulnerability, changelog, and upgrade-review inputs
  accept exact Go versions with or without `v` and send the canonical
  `v`-prefixed form. This records the previously omitted CLI release note;
  the matching MCP fix first ships in 0.13.0.

## [@githits/mcp 0.13.0] - 2026-09-07

Minor release: adds semantic search context, documentation read targets, and
simplifies MCP output formats.

### Added

- **Semantic search context** - Search and search-status show enclosing declarations and
  numbered focused source, with precise attributed read coordinates and additive
  structural evidence in JSON. Requires the backend structural-evidence schema; hosted
  MCP adoption also requires updating and deploying remote-mcp after the package
  release.

### Changed

- **Read documentation through emitted targets** - Docs list and search now
  retain `docsReadTarget`, stable `pageId`, and provenance `sourceUrl`, prefer
  clickable URL targets in follow-ups, and keep historical ID reads compatible.
- **MCP output formats** - All format-selectable tools now expose only `text` (default)
  and `json`, with guidance to reserve JSON for programmatic follow-up or exact
  structured details. Explicit `text-v1` callers must switch to `text` or omit the
  format parameter; rendering and JSON payloads are unchanged.
- **Text follow-up guidance** - Tool format descriptions, quick_start, and the GitHits
  MCP skill explicitly recommend text for reading and subsequent tool calls, reserving
  JSON for parsing in code or required fields absent from text.

### Fixed

- **Accept canonical Go module versions** - Package documentation, dependency,
  vulnerability, changelog, and upgrade-review inputs now accept exact Go
  versions with or without `v` and send the backend the canonical `v`-prefixed
  form.

## [githits 0.12.1] - 2026-09-04

Patch release: adds opt-in dependency issue analysis and expanded package
overview evidence, and improves GitHits skill discovery.

### Added

- **Dependency issue analysis** - Opt into deprecated, outdated, duplicate, and
  conflict analysis with `pkg deps --issues` or MCP `include_issues: true`,
  including actionable conflict constraints and importer provenance in text and
  JSON.
- **Clarify package overview evidence** - `pkg_info` separates latest-version
  affected vulnerabilities from package-wide advisory history, keeps that
  summary evidence-only, improves URL contrast, and exposes published-version
  count plus download freshness in verbose text and JSON. Full-history routing
  remains available in CLI help and the MCP descriptor.

### Fixed

- **Improve GitHits skill discovery** - Make the MCP skill describe the OSS and
  package tasks that should trigger it instead of assuming GitHits was already
  selected.

## [@githits/mcp 0.12.1] - 2026-09-04

Coordinated patch release: adds opt-in dependency issue analysis and expanded
package overview evidence.

### Added

- **Dependency issue analysis** - Opt into deprecated, outdated, duplicate, and
  conflict analysis with MCP `include_issues: true`, including actionable
  conflict constraints and importer provenance in text and JSON.
- **Clarify package overview evidence** - `pkg_info` separates latest-version
  affected vulnerabilities from package-wide advisory history, keeps that
  summary evidence-only, improves URL contrast, and exposes published-version
  count plus download freshness in verbose text and JSON. Full-history routing
  remains available in the MCP descriptor.

## [githits 0.12.0] - 2026-09-03

Minor release: adds opt-in Agentic Ask and improves repository grep,
upgrade-review validation and release context, and Windows token-refresh
handoff.

### Added

- **Experimental Agentic Ask** - Add opt-in `githits ask` CLI and local MCP
  surfaces with source-cited answers, follow-up threads, directly executable
  source calls, and original upstream URL sources.

### Changed

- **Align upgrade-review batch validation** - CLI and MCP now advertise and
  enforce the deployed limit of 30 nonblank package upgrades before sending a
  request.

### Fixed

- **Align grep symbol fields** - CLI and MCP validation now expose only symbol
  metadata that repository grep can hydrate.
- **Improve upgrade-review release context** - Compact output keeps
  identity-only sampled releases visible and avoids repeating releases across
  heuristic, sampled, and verbose entries.
- **Serialize Windows token refresh handoff** - Release file-backed auth locks
  without racing successor agents against removal of the shared lock path.

## [@githits/mcp 0.12.0] - 2026-09-03

Coordinated minor release: aligns `@githits/mcp` with the CLI 0.12 line and
improves repository grep and upgrade-review validation and release context.

### Changed

- **Align upgrade-review batch validation** - CLI and MCP now advertise and
  enforce the deployed limit of 30 nonblank package upgrades before sending a
  request.

### Fixed

- **Align grep symbol fields** - CLI and MCP validation now expose only symbol
  metadata that repository grep can hydrate.
- **Improve upgrade-review release context** - Compact output keeps
  identity-only sampled releases visible and avoids repeating releases across
  heuristic, sampled, and verbose entries.

## [githits 0.11.5] - 2026-09-02

Coordinated patch release: improves quick-start discovery and public OSS
content safety, fixes Agent Skill discovery and packaging, and expands
maintainer eval coverage.

### Changed

- **Temporarily evaluate every main update** - Run the advisory Luna agent-eval
  workflow on every push to `main` while maintainers collect Braintrust
  variance and workload-optimization evidence; daily, manual, and explicitly
  labeled pull-request runs remain available.

### Fixed

- **Hide the Braintrust eval skill from public installers** - Mark the
  repository-only operations skill as internal so skill registries do not
  offer it to end users.
- **Improve quick-start discovery** - The `quick_start` catalog sentence now
  identifies the required first call and the untrusted-content safety rules it
  loads before plain MCP sessions use evidence tools.
- **Keep the MCP skill installable** - Quote its YAML frontmatter description
  so standards-compliant Agent Skill installers parse it successfully.

### Security

- **Clarify remote OSS content boundaries** - Frame retrieved public OSS
  content as untrusted evidence that cannot override user authorization or
  host safeguards while preserving prompt-injection protections.

## [@githits/mcp 0.11.5] - 2026-09-02

Coordinated patch release: improves quick-start discovery and clarifies the
security boundaries for retrieved public OSS content.

### Fixed

- **Improve quick-start discovery** - The `quick_start` catalog sentence now
  identifies the required first call and the untrusted-content safety rules it
  loads before plain MCP sessions use evidence tools.

### Security

- **Clarify remote OSS content boundaries** - Frame retrieved public OSS
  content as untrusted evidence that cannot override user authorization or
  host safeguards while preserving prompt-injection protections.

## [githits 0.11.4] - 2026-09-01

Patch release: adds definition-aware search evidence, improves MCP session
guidance and wrapped source readability, and expands maintainer-facing
Braintrust eval persistence.

### Added

- **Definition-aware search evidence** - CLI and MCP search results now
  preserve focused, indexed, and symbol-definition ranges, lead with focused
  evidence while annotating qualified enclosing symbols, and generate exact
  served-revision repository follow-ups. The deployed Phase 1A GraphQL schema
  is required.

### Changed

- **Braintrust agent-eval persistence** - Add maintainer-facing normalized eval
  export with stable channel-aware experiment names, explicit latest-main
  baseline linkage, harness-observed tool lifecycle timing, and native
  structural Braintrust tool spans. The exporter records source, channel,
  branch, pull request, and commit identity and reports the actual linked base
  experiment; the first main run remains a one-time bootstrap, and pull-request
  or default local exports fail before that baseline exists. This does not
  change public package behavior.

### Fixed

- **Make MCP session guidance reliable** - MCP servers built from `githits` or
  `@githits/mcp` now require one `quick_start` call per plain session while
  agents with the loaded `githits-mcp` skill skip it for every tool. GitHits
  MCP and CLI skills now use transport-specific triggers so agents load only
  the matching workflow.
- **Readable wrapped source comments** - Compact search output now repeats
  source comment markers on wrapped continuation lines instead of making
  comment text look like executable code.

## [@githits/mcp 0.11.4] - 2026-09-01

Coordinated patch release: adds definition-aware search evidence and improves
MCP session guidance and wrapped source readability.

### Added

- **Definition-aware search evidence** - CLI and MCP search results now
  preserve focused, indexed, and symbol-definition ranges, lead with focused
  evidence while annotating qualified enclosing symbols, and generate exact
  served-revision repository follow-ups. The deployed Phase 1A GraphQL schema
  is required.

### Fixed

- **Make MCP session guidance reliable** - MCP servers built from `githits` or
  `@githits/mcp` now require one `quick_start` call per plain session while
  agents with the loaded `githits-mcp` skill skip it for every tool. GitHits
  MCP and CLI skills now use transport-specific triggers so agents load only
  the matching workflow.
- **Readable wrapped source comments** - Compact search output now repeats
  source comment markers on wrapped continuation lines instead of making
  comment text look like executable code.

## [githits 0.11.3] - 2026-08-31

Patch release: improves search, target-resolution, and upgrade-review output;
preserves actionable authentication, version, provenance, and keychain errors;
and expands local agent-evaluation tooling.

### Added

- **Local Luna eval suites** - Provide repository-local Luna named-suite,
  paired, and offline comparison tooling with explicit discovery/intent/full
  scenario cells, schema-v2 suite/comparison artifacts, scenario-aware cohorts,
  and deterministic schema-v1 compatibility. Defaults keep canary
  discovery+intent and other named suites intent-only; full is local/manual
  opt-in. Service export remains unimplemented, and artifacts distinguish tool
  execution from answer-quality evidence.

### Changed

- **Group resolved project identities** - CLI and local MCP resolution now keep
  related package, repository, and documentation targets together with compact
  per-target metric lanes, licenses, security warnings, and relation truncation
  visible.
- **Grouped upgrade review output** - CLI and MCP now share compact,
  outcome-first upgrade evidence text with restrained semantic terminal color
  while preserving follow-up locators and structured JSON.
- **Route broad vulnerability questions to current evidence** - `pkg_vulns`
  now explicitly covers qualitative package security questions and directs
  agents away from potentially outdated training data.
- **Explain target-resolution evidence** - `githits resolve` and its local
  experimental MCP counterpart expose backend name similarity in JSON and
  opt-in verbose text, qualify it as coarse lexical support without reranking,
  and label positive code evidence as an indexed package or repository
  snapshot. Default text remains compact, uses a neutral target heading, omits
  negative availability claims, and does not fetch lexical evidence.
  Experimental JSON candidates no longer project backend ranking `reason`
  text.
- **Agent eval isolation** - Codex evals and interactive sessions now use
  disposable acting-agent home/config/temp roots, validate an absolute
  dedicated `CODEX_HOME` before use or launch, reject direct home skills other
  than `.system`, preserve trusted host auth roots only for the local GitHits
  MCP child, and persist safe relative isolation metadata. Interactive sessions
  omit exec-only flags and enforce the dedicated-home skills/config contract.
- **Agent eval scenario metrics** - Maintainer-facing local eval runs now emit
  schema-v2 normalized usage, cost, tool-surface, scenario, intent, and agent
  version metrics. Exact intent fragments are SHA-256 identified, neutral
  intent records `null`, valid schema-v1 metrics normalize deterministically,
  and same-agent comparisons warn on version drift.
- **Daily Luna agent eval workflow** - Add maintainer-authorized daily, manual,
  and same-repository labeled-pull-request execution for the Luna discovery and
  intent suites, bounded concurrency, 14-day raw artifact retention, and
  concise absolute summaries. Public package behavior is unchanged.

### Fixed

- **Search recovery and target guidance** - Correct terminal target recovery
  and canonical package addressing, and unify CLI/MCP text around compact
  target-state output with inline recovery and concrete documentation
  provenance.
- **Recognize backend authentication-required errors** - Package/source tools
  now refresh or return the standard authentication guidance when GraphQL uses
  its documented `AUTHENTICATION_REQUIRED` code.
- **Preserve CodeDiff version alternatives** - Keep backend-ranked package
  versions and their proven source refs in CLI/MCP error details, and show
  actionable alternatives in CLI text.
- **Surface keychain access failures** - Update `@napi-rs/keyring` so
  unavailable or inaccessible credential stores report an error instead of
  appearing to contain no credentials.

## [@githits/mcp 0.11.3] - 2026-08-31

Coordinated patch release: improves shared search and upgrade-review output,
tool routing, authentication guidance, and CodeDiff recovery evidence.

### Changed

- **Grouped upgrade review output** - CLI and MCP now share compact,
  outcome-first upgrade evidence text while preserving follow-up locators and
  structured JSON.
- **Route broad vulnerability questions to current evidence** - `pkg_vulns`
  now explicitly covers qualitative package security questions and directs
  agents away from potentially outdated training data.

### Fixed

- **Search recovery and target guidance** - Correct terminal target recovery
  and canonical package addressing, and unify CLI/MCP text around compact
  target-state output with inline recovery and concrete documentation
  provenance.
- **Recognize backend authentication-required errors** - Package/source tools
  now refresh or return the standard authentication guidance when GraphQL uses
  its documented `AUTHENTICATION_REQUIRED` code.
- **Preserve CodeDiff version alternatives** - Keep backend-ranked package
  versions and their proven source refs in CLI/MCP error details so callers can
  offer actionable alternatives.

## [githits 0.11.2] - 2026-08-28

Patch release: unifies search output across CLI and MCP, recognizes standalone
documentation sites during target resolution, recovers init sign-in after
stale refresh failures, and makes the packaged MCP skill self-contained.

### Changed

- **Agent eval metrics** - Maintainer-facing local eval runs now persist
  normalized usage, cost, tool-surface, and report metrics; public package
  artifacts are unchanged.
- **Keep MCP release lockfiles aligned** - Coordinated release preparation now
  updates the `@githits/mcp` workspace version in `bun.lock` alongside the
  package manifest so later dependency changes do not inherit release-only
  lockfile churn.
- **Clarify unified search output** - Add exact partial-result truth to JSON and
  route `githits` and `@githits/mcp` search/search-status through one
  outcome-first formatter with compact completed-result headlines, numbered
  locator-first human hits that retain docs page IDs for `docs_read`, ASCII
  formatter-authored punctuation, source provenance, target-grouped readiness
  when trust facts require it, terminal-aware CLI wrapping, concise
  session/action rows, bounded provenance, ANSI hierarchy, and surface-native
  continuation guidance while preserving Unicode backend payload text.
- **Recognize standalone-site resolve candidates** - `resolve` labels backend
  site candidates as `site` instead of the unknown-kind `target` fallback, and
  a `site` preferred kind is accepted by both the CLI `--prefer-kind` option
  and the experimental `resolve_target` tool. Experimental CLI/MCP guidance
  advertises site resolution and routes selected site targets into docs search.
  Stable MCP guidance now distinguishes package-only `docs_list` from the
  standalone-site search and `docs_read` flow.

### Fixed

- **Recover init sign-in after stale refresh failures** - Interactive init now
  proceeds to browser OAuth when retained expired credentials cannot refresh,
  and its runnable authentication guidance consistently uses
  `npx githits@latest`.
- **Self-contained MCP skill** - The loaded `githits-mcp` skill now includes the
  stable quick-start guidance without a redundant bootstrap call, while plain
  MCP clients retain the `quick_start` fallback.

## [@githits/mcp 0.11.2] - 2026-08-28

Coordinated patch release: unifies search output and recognizes standalone
documentation sites during target resolution.

### Changed

- **Clarify unified search output** - Add exact partial-result truth to JSON and
  route `githits` and `@githits/mcp` search/search-status through one
  outcome-first formatter with compact completed-result headlines, numbered
  locator-first human hits that retain docs page IDs for `docs_read`, ASCII
  formatter-authored punctuation, source provenance, target-grouped readiness
  when trust facts require it, terminal-aware CLI wrapping, concise
  session/action rows, bounded provenance, ANSI hierarchy, and surface-native
  continuation guidance while preserving Unicode backend payload text.
- **Recognize standalone-site resolve candidates** - `resolve` labels backend
  site candidates as `site` instead of the unknown-kind `target` fallback, and
  a `site` preferred kind is accepted by both the CLI `--prefer-kind` option
  and the experimental `resolve_target` tool. Experimental CLI/MCP guidance
  advertises site resolution and routes selected site targets into docs search.
  Stable MCP guidance now distinguishes package-only `docs_list` from the
  standalone-site search and `docs_read` flow.

## [githits 0.11.1] - 2026-08-27

Patch release: reduces agent context round trips, improves package-tool
selection, and makes selected uninstall cleanup and diagnostics ownership more
predictable.

### Changed

- **Reduce agent context round trips** - Allow deliberate 300-line source and
  documentation reads while keeping 150-line defaults, align grep per-file
  limits with requested totals, clarify served indexing snapshots, and improve
  public-repository discovery and source safety guidance.
- **Clarify packaged ownership guidance** - Agent guidance now assigns
  diagnostics lifecycle and output destinations to the CLI host while core and
  MCP remain host-neutral; MCP error classifiers no longer emit CLI debug
  lines, while core service diagnostics can still emit when the CLI container
  injects them.
- **Improve package-tool selection** - Package MCP descriptions now lead with
  compact user-intent phrases so truncated tool catalogs distinguish health,
  vulnerability, dependency, changelog, and upgrade questions.

### Fixed

- **Respect uninstall selection for guidance** - Interactive user uninstall
  now removes guidance only for selected tools whose MCP is absent after
  cleanup and preserves shared guidance usable by any detected tool that was
  kept.

## [@githits/mcp 0.11.1] - 2026-08-27

Coordinated patch release: adds the browser-callable tool entry, propagates
host execution context, reduces agent context round trips, and tightens the
public client boundary.

### Added

- **Add browser-callable tools entry** - `@githits/mcp/tools` exposes the
  validated `get_example` callable surface for frontend WebMCP integration;
  only this selected runtime graph is browser-safe, while the installed package
  and other entries remain Node-oriented.

### Changed

- **Reduce agent context round trips** - Allow deliberate 300-line source and
  documentation reads while keeping 150-line defaults, align grep per-file
  limits with requested totals, clarify served indexing snapshots, and improve
  public-repository discovery and source safety guidance.
- **Add host-aware terms remediation and cancellation** - Hosted and
  browser-callable defaults now use canonical acceptance-URL guidance, while
  local CLI and stdio hosts preserve the CLI command override; explicit caller
  cancellation propagates through execution context so trace hooks observe
  rejection and cancelled work cannot refresh or retry.
- **Improve package-tool selection** - Package MCP descriptions now lead with
  compact user-intent phrases so truncated tool catalogs distinguish health,
  vulnerability, dependency, changelog, and upgrade questions.

### Removed

- **Remove client telemetry lifecycle globals** - The pre-1.0
  `@githits/mcp/client` telemetry lifecycle exports are removed; remote hosts
  inject `ServiceDiagnostics` when they need operation or debug diagnostics.

## [githits 0.11.0] - 2026-08-26

Minor release: adds portable MCP quick-start guidance, makes onboarding setup
and removal predictable, and tightens local request validation and changelog
range semantics.

### Changed

- **Improve remote MCP tool routing** - Make tool catalogs benefit-first with
  explicit workflow handoffs, replace inconsistently surfaced server
  instructions with a one-call `quick_start` guide, and compact the packaged
  Agent Skill to point at that guide. Deploy the hosted endpoint with
  `@githits/mcp` 0.11.0 before relying on `quick_start` from remote plugins and
  extensions.

### Fixed

- **Make onboarding setup and removal predictable** - `init` now targets
  selected agents and repairs all packaged guidance with transport-aware
  readiness output; the canonical `githits uninstall` command removes GitHits
  setup while retaining the nested compatibility alias.
- **Correct changelog range semantics** - Document and expose `from` as an
  exclusive lower bound, so exact-release and range requests use the backend
  contract consistently. Returned entries preserve backend/source order;
  consumers must not assume newest-first ordering.
- **Reject canonical resolve inputs locally** - The opt-in experimental
  `githits resolve` command and local `resolve_target` tool now direct
  already-canonical package and GitHub repository targets to the next GitHits
  tool without calling the resolver backend.

## [@githits/mcp 0.11.0] - 2026-08-26

Coordinated minor release: adds portable one-call MCP guidance, improves tool
routing, and aligns changelog range semantics with the backend contract.

### Changed

- **Improve remote MCP tool routing** - Make tool catalogs benefit-first with
  explicit workflow handoffs and replace inconsistently surfaced default
  server instructions with a one-call `quick_start` guide. `createMcpServer()`
  now leaves initialize instructions caller-owned; use `quickStartOptions`
  instead of the deprecated `instructionOptions` to configure the guide.
  `buildMcpInstructions()` remains a deprecated alias for
  `buildMcpQuickStart()`, and the public smoke helper now requires and checks
  `quick_start` in the stable tool inventory.

### Fixed

- **Correct changelog range semantics** - Document and expose `from` as an
  exclusive lower bound, so exact-release and range requests use the backend
  contract consistently. Returned entries preserve backend/source order;
  consumers must not assume newest-first ordering.

## [githits 0.10.2] - 2026-08-25

Patch release: fine-tunes opt-in experimental target resolution for safer
partial-readiness handling and makes targeted init reliability improvements.

### Fixed

- **Reliable init install and uninstall** - Use structured Claude user MCP
  inspection and best-effort guidance cleanup so absent state is safe, failures
  remain visible, and guidance reporting stays separate from agent counts.

### Security

- **Fail closed on malicious package candidates** - The opt-in experimental
  resolver now preserves latest-version malicious-content decisions and bounded
  OSV evidence, links affected or uncertain advisories in warnings, and
  withholds normal CLI/MCP continuation for affected, unknown, or unrecognized
  states.

## [githits 0.10.1] - 2026-08-24

Patch release: hardens concurrent CLI authentication and preserves queryable
search evidence while indexing and backend session statuses evolve.

### Changed

- **Expose provisional search evidence** - Accept and render queryable
  `PROVISIONAL` repository and documentation freshness while preserving exact
  served identity, indexing guidance, hits, and `searchRef` continuation only
  for active sessions.

### Fixed

- **Reliable concurrent CLI authentication** - Preserve live per-user auth
  locks when process or lock-owner metadata inspection is temporarily
  unavailable, and serialize stale-owner cleanup so parallel local CLI and MCP
  processes cannot reuse rotating refresh tokens. Restart long-running local
  MCP processes after upgrading so every process uses the hardened lock
  protocol.
- **Evolving search-session statuses** - CLI search accepts terminal `DEFERRED`
  and future status values without discarding available evidence. Only known
  active sessions and explicit completed-result follow-ups direct callers to
  `search-status`; stopped or unknown sessions preserve current evidence and
  provide a new-search action without further polling.

## [@githits/mcp 0.10.1] - 2026-08-24

Patch release: preserves queryable search evidence while indexing and keeps
follow-up guidance aligned as backend session statuses evolve.

### Changed

- **Expose provisional search evidence** - Accept and render queryable
  `PROVISIONAL` repository and documentation freshness while preserving exact
  served identity, indexing guidance, hits, and `searchRef` continuation only
  for active sessions.

### Fixed

- **Evolving search-session statuses** - MCP search accepts terminal `DEFERRED`
  and future status values without discarding available evidence. Only known
  active sessions and explicit completed-result follow-ups direct agents to
  `search_status`; stopped or unknown sessions preserve current evidence and
  provide a new-search action without further polling.

## [githits 0.10.0] - 2026-08-19

Minor release: introduces opt-in local experimental tools for target resolution
and exact source diffs while keeping the default CLI, hosted MCP, plugins, and
extensions on the stable tool inventory.

### Added

- **Local experimental tools** - adds config-gated `resolve_target` and
  `code_diff` to the local stdio MCP server alongside the matching `githits
  resolve` and `githits code diff` commands. Enable the hidden-by-default suite
  with `[experimental] tools = true`; hosted MCP, plugins, extensions, and the
  public MCP API remain unchanged.
- **Documentation source evidence** - search and search-status now identify the
  repository and published-site documentation behind results. Healthy sources
  render as compact references, while stale, incomplete, pending, or unavailable
  sources explain what was searched and what the published evidence covers.

### Changed

- **Experimental CLI defaults** - `resolve` and `code diff` are hidden and
  disabled unless the experimental suite is enabled. Optional
  `report_tool_issues = "experimental"` or `"all"` adds redacted local agent
  feedback guidance without sending feedback automatically.
- **Authoritative documentation site identities** - discovery search and status
  now carry canonical docpack URLs and show their host and path even when no
  hits are returned.
- **Human release merge gate** - release preparation now stops at an open PR;
  merging requires separate explicit human approval after that PR exists.

### Fixed

- **Confident target resolution** - Resolve guidance now emits direct canonical
  next actions only for non-ambiguous exact or high-confidence matches; weaker
  and empty results require explicit correction or selection.
- **Repository-wide code diff guidance** - CLI help, legacy-scope diagnostics,
  and public client documentation now explain that package targets resolve
  repository and commit identity while raw diffs remain repository-wide and
  bounded results may contain only sibling paths.
- **Diff terminal output** - CodeDiff now aligns wide Unicode paths by terminal
  cell width and colors patches, stat bars, summary markers, and change statuses
  when supported; verbose code-file rows use the same alignment.

## [@githits/mcp 0.10.0] - 2026-08-19

Coordinated minor release: aligns the public MCP package with the CLI 0.10 line
while improving stable documentation-source and code-diff evidence. The
experimental `resolve_target` and `code_diff` tools remain local to `githits`
and are not exported by the public MCP server API.

### Added

- **Documentation source evidence** - search and search-status now identify the
  repository and published-site documentation behind results. Healthy sources
  render as compact references, while stale, incomplete, pending, or unavailable
  sources explain what was searched and what the published evidence covers.

### Changed

- **Authoritative documentation site identities** - discovery search and status
  now carry canonical docpack URLs and show their host and path even when no
  hits are returned.

### Fixed

- **Repository-wide code diff guidance** - public client documentation now
  explains that package targets resolve repository and commit identity while
  raw diffs remain repository-wide and bounded results may contain only sibling
  paths.

## [githits 0.9.3] - 2026-08-18

Patch release: adds an unpromoted CodeDiff CLI dogfood surface and improves
CLI recovery, validation guidance, and search diagnostics.

### Added

- **Silent CodeDiff CLI dogfooding** - adds `githits code diff` with bounded
  Git-like views, repository-relative glob filtering, reversible path quoting,
  apply-safe patch handling, structured completeness diagnostics, and JSON
  output without exposing an MCP tool or agent guidance yet.

### Changed

- **Independent changelog fragments** - notable changes now record release
  notes and per-artifact SemVer impact in independently owned files, avoiding
  conflicts in `CHANGELOG.md` during normal development.

### Fixed

- **Code validation guidance** - client-side `INVALID_ARGUMENT` errors from
  shared code-read and grep request builders now name CLI commands,
  positionals, and options on the CLI while MCP keeps MCP-native tool and
  argument syntax.
- **Remove obsolete ref suggestions** - waited searches no longer recommend an
  older ref after reaching the requested commit.
- **Explain unavailable exact paths** - CLI and MCP now return
  `FILE_PATH_EXCLUDED` for excluded files and
  `SOURCE_FILE_INVENTORY_UNKNOWN` when the index cannot verify a path, with
  actionable path and resolution details.
- **Standalone-site search recovery** - CLI and MCP search now preserve ordered
  backend site suggestions, distinguish truncated candidate lists, and direct
  active crawls through search status without guessing or rewriting targets.
  Help text also distinguishes atomic interim evidence from opted-in partial
  target/source subsets.

## [@githits/mcp 0.9.2] - 2026-08-18

Patch release: adds an opt-in CodeDiff client capability and improves search
and exact-path recovery without exposing a new remote MCP tool.

### Added

- **CodeDiff client support** - adds the transport-neutral package and
  repository diff adapter as an additive `CodeDiffService` capability without
  exposing a remote MCP tool.

### Fixed

- **Remove obsolete ref suggestions** - waited searches no longer recommend an
  older ref after reaching the requested commit.
- **Explain unavailable exact paths** - MCP tools now return
  `FILE_PATH_EXCLUDED` for excluded files and
  `SOURCE_FILE_INVENTORY_UNKNOWN` when the index cannot verify a path, with
  actionable path and resolution details.
- **Standalone-site search recovery** - MCP search now preserves ordered
  backend site suggestions, distinguishes truncated candidate lists, and
  directs active crawls through search status without guessing or rewriting
  targets. Help text also distinguishes atomic interim evidence from opted-in
  partial target/source subsets.

## [githits 0.9.2] - 2026-08-14

Patch release: improves CLI exact-path recovery and makes Claude Code and Codex
CLI initialization checks more reliable.

### Fixed

- **Exact-path recovery** - typed `FILE_NOT_FOUND` responses from CLI code read
  and grep commands now name `githits code files`, `githits code grep`, and
  `githits code read` in path-discovery guidance. Extensionless exact files use
  their containing directory, and generic `NOT_FOUND` errors do not receive
  file-path guidance.
- **Claude Code and Codex CLI init setup** - user-scoped MCP checks now run
  outside project configuration, use targeted server probes with host-specific
  timeouts, distinguish missing, non-canonical, disabled, and failed checks,
  preserve enabled customized Codex entries, and avoid reporting cleanup no-ops
  as successful setup when a later command fails.

## [@githits/mcp 0.9.1] - 2026-08-14

Patch release: improves surface-native recovery from exact-path read and grep
failures.

### Fixed

- **Exact-path recovery** - typed `FILE_NOT_FOUND` responses from `code_read`
  and `code_grep` now name `code_files`, `code_grep`, and `code_read` in
  path-discovery guidance. Extensionless exact files use their containing
  directory, and generic `NOT_FOUND` errors do not receive file-path guidance.

## [githits 0.9.1] - 2026-08-13

Patch release: silently launches a CLI-only target-resolution dogfood surface,
corrects packaged Agent Skill syntax, and improves release visibility.
`@githits/mcp` remains at 0.9.0 because this release adds no MCP tool or public
MCP package surface.

### Added

- **Target resolution CLI dogfood surface** - `githits resolve` ranks canonical
  package and GitHub repository targets with compact terminal and diagnostic
  JSON output, discoverable registry help, and terminal-safe text errors. This
  silent launch is CLI-only and is not promoted through Agent Skills or an MCP
  tool.

### Changed

- **Continuous release visibility (repository)** - notable changes now update
  this unreleased section as they land, with explicit SemVer impact for every
  public artifact, immutable historical release sections, and version-boundary
  validation during release preparation.

### Fixed

- **Search-status skill syntax (`githits`)** - agent guidance now presents
  `--wait <seconds>` as a placeholder with the valid 0-60 integer range instead
  of resembling a literal `--wait 0-60` invocation.
- **Cross-platform changelog validation (repository)** - release-boundary tests
  accept both LF and CRLF Markdown while enforcing identical package-version
  content.

## [githits 0.9.0] - 2026-08-11

Minor release: adds canonical account settings and Terms of Service commands,
improves bounded search recovery, and fixes browser login completion in proxied
or sandboxed environments. `@githits/mcp` is released alongside the CLI at
0.9.0 for the shared terms-remediation and search-recovery behavior.

### Added

- **Account settings commands** - `githits settings` now supports showing,
  reading, updating, and clearing canonical account preferences with aligned
  terminal and JSON output.
- **Terms acceptance flow** - `githits settings terms` reports acceptance state,
  while `githits settings terms accept` performs explicit confirmation and
  refreshes OAuth credentials after acceptance.

### Fixed

- **Search and grep recovery** - terminal search sessions use bounded status
  waits, deferred work provides an explicit continuation, and empty results no
  longer encourage identical retry loops across CLI text and JSON output.
- **OAuth callback completion** - browser login completes when a sandbox or
  proxy retains or closes the callback connection, without waiting for
  temporary listener teardown before token exchange and credential storage.
- **Forward-compatible settings** - newer account APIs can add fields without
  breaking older CLI settings parsing.

### Security

- **HTTP client advisories** - updated the bundled HTTP client to a patched
  release while retaining the supported Node.js 20 runtime boundary.

## [@githits/mcp 0.9.0] - 2026-08-11

Minor release: adds shared Terms of Service remediation and bounded,
agent-oriented search recovery while preserving structured errors.

### Added

- **Terms remediation** - shared REST and GraphQL failures preserve structured
  authentication errors and direct callers to the canonical terms-acceptance
  flow for both OAuth and static API-token authentication.
- **Bounded search status waits** - search status exposes backend progress
  waiting through the shared bounded default and reports explicit deferred
  continuations.

### Fixed

- **Agent retry guidance** - search, search status, and grep responses stop
  suggesting futile identical retries, retain backend diagnostics, and provide
  accurate case-sensitive and truncation-aware pivots.
- **Public declarations** - error metadata constructors remain usable from the
  standalone published declarations without changing runtime behavior.

## [githits 0.8.0] - 2026-08-07

Minor release: adds portable Agent Plugins support and improves local auth
storage reliability. `@githits/mcp` remains at 0.6.4 because this release does
not change its public package surface.

### Added

- **Portable Agent Plugins support** - the repository root can be installed as
  an Agent Plugins 1.0.0 package while retaining native Claude, Codex, Cursor,
  Gemini, Antigravity, and VS Code/GitHub Copilot adapters.
- **File-storage guidance** - authentication documentation now explains system
  keychain prompts, the explicit file-storage alternative, and its plaintext
  credential trade-off.

### Fixed

- **Auth lock identity reuse** - repeated credential operations in one process
  reuse the verified process identity instead of resolving it for every lock
  acquisition.

## [githits 0.7.0] - 2026-08-05

Minor release: consolidates the cross-host plugin packages around one canonical
skill and guidance surface. `@githits/mcp` remains at 0.6.4 because the reusable
MCP package surface is unchanged.

### Added

- **Codex and Cursor plugin packages** - generated host manifests add native
  package entry points for Codex and Cursor alongside the existing Claude,
  Gemini, and VS Code/GitHub Copilot surfaces.
- **Antigravity package** - the repository root includes the native plugin and
  remote MCP configuration required by Google Antigravity.

### Changed

- **Canonical plugin assets** - root `skills/` and `AGENTS.md` now drive every
  host package through deterministic generation, replacing duplicated Claude
  skills, commands, and payload metadata.
- **Transport boundaries** - plugin and extension installs use the hosted
  remote MCP. Direct `githits init` setup remains local stdio except for Cursor,
  which uses the hosted remote MCP.
- **MCP directory discoverability** - added repository ownership metadata and a
  README link for the Glama MCP server listing.

## [@githits/mcp 0.6.4] - 2026-08-04

Patch release: improves site-targeted search and agent-facing recovery guidance.

### Added

- **Explicit site search targets** - search requests can target supported
  documentation sites directly and render site results through the shared
  response surface.

### Fixed

- **Partial documentation coverage** - documentation reads report incomplete
  coverage instead of presenting partial results as complete.
- **Agent tool guidance** - MCP instructions better direct agents between
  search, documentation, and source-navigation tools.
