# GitHits package CLI reference

## Identify the package and release

- A package target is `registry:name`, or `registry:name@version` for commands
  that accept a release. Maven includes the group and artifact
  (`maven:group:artifact@version`). Go uses its full module path
  (`go:example.org/module@v1.2.3`). Go exact versions accept numeric spelling
  without the leading `v`, including pseudo versions. In other ecosystems,
  omit the leading `v` in changelog ranges except Swift release tags.
- For an ambiguous name, use `githits resolve "<name>" --registry <registry>`
  when the ecosystem is known. Check the returned registry, identity and
  confidence before using a result. Use the canonical coordinate once known.
- Versioned commands accept exact versions or component prefixes. A prefix such
  as `@1.2` selects an eligible release in that line. Use exact versions when
  comparing concrete releases. Semver requirements such as `^1.2` belong to
  the package manager. Use `from..to` for release intervals.
- `githits pkg info <registry:name[@version]>` accepts an exact release or a
  numeric prefix. Omit the version for the default release. For a batch,
  repeat `--package <registry:name[@version]>` up to 30 times.
- Use `--json` only for code consuming raw fields or required fields absent from text.
  `pkg info --json` returns a `results` array even for one lookup. Each entry
  holds `info` or an error. Distinguish the requested selector (`requestedVersion`),
  selected release (`version`, `publishedAt`) and registry latest (`latestVersion`,
  `latestVersionPublishedAt`). Preserve `VERSION_NOT_FOUND` and any suggestions.
- Use `--verbose` for license evidence, support dates and publisher notices.
  Separate package-wide advisory history from findings on the selected release.
  Distinguish the artifact registry from the source repository.

Common registries include `npm`, `pypi`, `hex`, `crates`, `nuget`, `maven`,
`packagist`, `rubygems`, `go`, `swift`, `vcpkg`, `zig` and `pub`.
`cargo:` is an alias for `crates:`. Use `pub:<name>` for Pub packages.
SDK graph namespaces such as `flutter_sdk` are source identities.
Swift targets use `swift:github.com/<owner>/<repo>` or
`swift:gitlab.com/<group>/<repo>`. Zig uses `zig:gh/<owner>/<repo>` or
`zig:cb/<owner>/<repo>`. Check command help when registry support matters.

## Dependency and compatibility facts

`githits pkg deps <registry:name@version>` shows direct runtime dependencies.
Choose the relevant group with `--lifecycle peer`, `--lifecycle optional`,
`--lifecycle build`, or `--lifecycle development`. Use `--lifecycle all` for
feature or target framework groups. Use `--depth N` (1–10) for a bounded
transitive graph. `--issues` adds full-graph issue analysis.
`--verbose` shows complete group or issue metadata.

Read declared ranges and conditions as publisher constraints. Graph-resolved
versions describe GitHits' resolution. Use the project's resolver and lockfile
for installed versions and chosen features. Empty or unavailable groups can
require the exact publisher manifest as a fallback. Build flags, API defaults,
deployment behavior and application reachability need their own evidence.

## Upgrade and release notes

- For every upgrade of the same package identity, use
  `githits pkg upgrade-review <registry:name@current> --to <target>`.
  Use the default transitive check. Use `--no-transitive-security` only when
  the requested scope explicitly limits the assessment to direct advisories.
  `--dependency-issues` adds dependency-issue analysis when relevant.
- Batch up to 30 upgrades by repeating
  `--package <registry:name@current>..<target>` on one `upgrade-review`.
  Add `--verbose` for full reports when a triage row leaves a concrete gap.
- In npm CLI 0.46.0 or later, compare upstream security support and registry
  notices for both releases.
  In JSON, check `reviews[].lifecycle.current` and `reviews[].lifecycle.target`.
  Keep missing or disputed support dates explicit.
- Check deprecation, peer and dependency changes, changelog statements,
  direct and transitive advisories, and coverage gaps. Reuse the fixed, added
  and still-present findings. Look up a release or advisory only for a
  missing material detail. Open a linked migration guide when needed to
  determine what to change.
- Use `githits pkg changelog <registry:name@version>` for one release.
  `@from..to` excludes the start and includes the end. `@from..` reads forward,
  `@..to` caps by version and a bare coordinate gives latest-mode entries.
  `--limit` applies only to latest mode and upper-cap queries. An exact release
  or a start-bounded interval already sets the scope.
- Keep the parsed text if it answers the question. Use `--no-body` for a
  version/date/URL timeline and `--verbatim` for original publisher wording.
  `--changes actionable|important|all` narrows or broadens selected statements
  on changelog and upgrade review. Preserve uncertain or unclassified facts
  that matter. Generated commit summaries, parsed originals and gaps in coverage
  are separate evidence. Retry an exact version when a relevant release was
  missing from a broader query.

To compare behavior across two releases, use
`githits code diff <registry:name> <from>..<to> -- <path-glob>` with one
repository-relative path or quoted glob. Use `--name-status` in place of the
path filter if you first need the changed file list. Repository tags can
cover multiple packages. Check the returned refs and paths before attributing
changes to the selected artifact. For one release, read the relevant member
at that version. For multiple sources, use `githits research [target] "<question>"`.
Reuse a well-sourced answer. Open a citation only for a specific gap or conflict.

## Advisory assessment

- With CLI 0.46.0 or later, pass 2–30 exact releases together, for example
  `githits pkg vulns npm:express@4.18.2 npm:lodash@4.17.21`.
  Each position costs one lookup. Batch results follow input
  order. Match the inspected version and distinguish unknown coverage from
  no known findings. A failed target sets exit status 1 while leaving other
  results on stdout. Only `--verbose` and `--json` apply to batches.
- `githits pkg vulns <registry:name@version>` assesses known advisories for a
  specific release. Use `--scope all` to include additional historical and
  unknown assessments, or `--scope unknown` for unresolved rows.
  `--include-withdrawn` adds withdrawn direct advisories.
- `--transitive` adds advisories for GitHits' resolved graph. Verify which
  versions and paths actually occur in the local lockfile. An advisory found
  for a related package requires applicability evidence before attribution.
- `--verbose` expands affected ranges, fixes, bundled evidence and coverage
  gaps. Distinguish potential bundled matches from direct findings. For full
  OSV reports on selected direct advisories, use `--details` on a single
  package. Live sources can differ from imported assessments or fail
  independently. Preserve the assessment and diagnostics.
- `githits vulns <ids...>` looks up advisory IDs and affected packages.
  Preserve ID spelling, aliases and independent outcomes. `--verbose` previews
  the source. For complete returned details on one ID, including a transitive
  finding, use `githits vulns <id> --verbose --json`.
  Check the installed version with `pkg vulns`. A range boundary alone does
  not establish a fix. Verify any proposed fixed release and its compatibility.

## Invocation and recovery

Use the installed `githits` binary. If it is unavailable, obtain authorization
before using `npx -y githits@latest`, which downloads and executes the CLI.
For `REAUTH_REQUIRED`, relay the supplied URL and wait. Respect retry delays.
After the user completes an authorized action, retry once. In automation,
report authorization gaps instead of starting OAuth. Use the hosted tool
mapping in `githits-mcp` when using MCP. If the `pkg_vulns` schema includes `targets`,
batch exact releases there. Otherwise use one `target` per call. Standalone
advisory-ID lookup is a CLI capability.
