# Compact upgrade reviews by default

## Upgrade reviews

[PR #853](https://github.com/githits-com/githits-cli/pull/853) implements
compact text and JSON for CLI and local MCP in TypeScript and Rust.
[The upgrade review contract](../implementation/pkg-upgrade-review.md#compact-json-for-triage)
owns the summary fields, verbose migration and hosted adoption requirements.
The breaking default requires a minor release of both pre-1.0 packages.
The PR records the comparisons and verification.

## Remaining work after merge

**Outcome** identify remaining waste in info, vulns, deps and changelog
without copying the upgrade schema everywhere. **Dependency** measured
post-change behavior. **Assumption** each command serves a different decision.
**Unknown** which surfaces merit changes. Reorient after the implementation
merges. Record only demonstrated gaps in the backlog. No other breaking
changes included. Retire this plan after clean final review with durable
contracts in implementation docs, unresolved large work in the backlog and
verification on the owning PR.
