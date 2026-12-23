# Package registry input aliases

`cargo:` selects the same public crates.io package as `crates:` in CLI and MCP
package targets. Structured registry inputs also accept `cargo`. Registry spelling
is case-insensitive and trims surrounding whitespace, including the prefix segment
in compact addresses. Package names, versions, ranges and existing restrictions
(such as unpinned `pkg_info` and unversioned diff targets) remain unchanged.
This adds no alternate Cargo registry or PURL input syntax.

## Ownership and canonical identity

The shared registry parser accepts both spellings. Canonical unions, type
guards, registry lists and GraphQL enums use `crates` / `CRATES`.
MCP package-spec owns compact address grammar. Shared summary, dependency,
vulnerability, upgrade-review, package-doc listing and resolver-filter builders
normalize registry spelling before enum conversion or capability checks. Resolver
filters deduplicate after normalization. Unknown prefixes do not fall back to npm.

Navigation, search, changelog and diff inherit compact normalization. Presentation
recognizes retained Cargo labels as packages and constructs canonical package
actions through package-spec. The deprecated code-files command uses shared prefix
admission for its conflicting `--repo-url` positional check, even for malformed
package-looking input. Version/ref recovery uses the same spelling parser to match
caller operands against canonical backend identities before building retry actions,
preserving version ranges and semantic fragments.

Unified read/list/grep intentionally preserve target bytes for backend parsing;
raw request/replay/attribution labels may retain `cargo:`. Do not duplicate address
grammar in those request builders or rewrite evidence labels merely for spelling.

## Delivery and rollout

The CLI normalizes package metadata requests locally. Verify commands
that forward the original spelling against each supported service.
Check the published CLI and hosted MCP separately using the cases in the
[rollout backlog](../plans/open-backlog.md#cargo-alias-rollout-and-hosted-adoption--2026-10-19).

## Verification

Focused tests cover alias/canonical params, compact grammar, raw target forwarding,
CLI/MCP parity and recovery actions, including missing-version failures. Root/MCP
builds, packed external consumers and private import boundaries are validated.
Unauthenticated smoke proves startup, registration and auth handling only; it
does not establish live alias support. The required qualitative eval completed
without GitHits calls and provides no alias-use or graded-quality evidence.
