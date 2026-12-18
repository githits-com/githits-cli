# Typed package read versions

Typed package query/read selectors accept an exact release version or an
ecosystem-agnostic numeric component prefix. A prefix selects the newest eligible
stable release whose components match: `npm:express@5` selects 5.x.y,
`crates:tokio@1.43` selects 1.43.x, and `crates:log@0.4` selects 0.4.x.
This does not apply native Cargo caret semantics. Manifest, SBOM, and audit
dependency resolution retain their native constraint behavior.

General typed read ranges (`^`, `~`, comparisons, unions, and intervals) are
rejected. Existing equality markers and dotted `x`/`*` aliases remain accepted by
the generic grammar. As a compatibility exception, Cargo `=1.43` keeps the public
exact label while internally selecting the 1.43 prefix. Omitted versions,
`latest`, and default aliases retain their existing selection policy.

These rules do not redefine changelog release intervals, code-diff comparisons,
or dependency constraints reported from manifests.

## Ownership and evidence

The backend owns version interpretation and release selection. CLI/MCP parse
target coordinates and forward version inputs through existing normalization;
they do not implement an ecosystem-specific prefix parser. Cross-tool agent
guidance belongs in `buildMcpQuickStart()` and its exact public `githits-mcp`
skill copy. CLI code/package skills express the same policy independently;
schemas and help give concise syntax hints.

Prefixes use `package_version_prefix` and `prefix_current`/`prefix_provisional`
evidence; exact versions keep their existing exact kinds and reasons. Detailed
kind/freshness values are extensible strings. The legacy nullable
`DiscoveryRequestedRefKind` stays null for prefixes and constraints; no strict
enum addition is needed. Preserve served-version provenance rather than
presenting a prefix as an exact published version.

Hosted MCP receives this guidance after its server adopts a released
`@githits/mcp` package and deploys it.

## Go release provenance

In the TypeScript CLI and MCP package, package overviews, vulnerability checks
(including batch items), upgrade reviews, and exact-version changelogs use the
backend's selected release identity.
The two sides of an upgrade have independent provenance. The client requests
identity on the first report page where it can be used. Changelog ranges have
no single selected release and carry no provenance.

A repository tag proves the source for the root Go module at a commit. Text
shows the tag name and uses the same compact repository and commit display as
source tools. The batch header names the package. Upgrade reviews label each
tag-based side and state once which releases Go does not publish as module
versions. JSON preserves the full commit and qualified ref. Published releases
have `{"kind":"REGISTRY"}` in JSON. Unknown provenance is omitted, and the
advisory verdict and coverage continue to come from their own evidence.

Production must support the provenance fields before clients using them ship.
Development smoke verifies the contract in development. Confirm production
schema support separately before merging the client change.
