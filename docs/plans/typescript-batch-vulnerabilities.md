# Batch exact release checks in the production GitHits clients

People checking several installed versions should get one ordered report from
the npm CLI or hosted MCP. Local TypeScript and native MCP must accept the same
calls. One implementation PR keeps the generated descriptor honest. A separate
release and host update put it in production.

## Evidence and boundaries

- [PR #701](https://github.com/githits-com/githits-cli/pull/701) explicitly scoped
  batching to native CLI. At main 0358acb, `src/commands/pkg/vulns.ts` rejects a
  second operand before dispatch. The MCP factory requires a string `target`.
  Both use the single GraphQL report. Native MCP also takes one string.
- [PkgSeer GraphQL contract](https://github.com/githits-com/pkgseer-backend/blob/47bf57d4e6aa71682e57e05f2a203f5da3951f13/docs/implementation/GRAPHQL.md#L7-L31)
  and `lib/pkg_seer_web/graphql/types/package_types.ex` define
  `packageVulnerabilitiesBatch`. Use the existing code navigation endpoint and
  authenticated GraphQL client. This keeps shared backend reads and admission,
  avoids a loop of paid calls and requires no new REST configuration.
  Rust already has the equivalent REST implementation.
- [Hosted service composition](https://github.com/githits-com/githits-remote-mcp/blob/8115713be912251149dab5c2a223dce73dc43624/src/services/request-services.ts#L117-L121)
  injects the package's concrete service. That snapshot pins 0.45.0.
  Repository evidence establishes capability, not live deployment.
- Assumption for both steps: use the native direct-check semantics and the
  existing `pkg_info` MCP batch convention. Product decisions outstanding: none.
  Dependencies are the GraphQL field, native REST route and coordinated package
  adoption. No scan, lockfile, upgrade-review, auth, billing or backend changes.

## 1. Deliver one batch contract in the clients

Outcome: the built npm CLI and both local MCP servers can check multiple pins
without changing existing single reports. Depends on the contracts above.
No additional assumptions or unresolved design decisions.

| Input | Behavior |
| --- | --- |
| `githits pkg vulns npm:form-data@4.0.6 npm:form-data@4.0.7` | 2–30 positional specs select batch. Only report options `--verbose` and `--json` apply. |
| `pkg_vulns {"targets":["npm:form-data@4.0.6","npm:form-data@4.0.7"]}` | 1–30 entries always select batch, even one. Allow `verbose` and `format`. |
| One CLI operand or MCP `target` | Keep current latest, prefix, filters, source details, bundled and transitive paths and output shape. |

1. Start with failing parser and wire cases. In the CLI use variadic operands
   and the same preparation in pre-action validation and execution. For MCP
   follow `package-summary.ts`: blank scalar or empty list counts as absent,
   reject both populated or neither. Reject blank list entries, malformed
   coordinates, missing versions, trailing @, excessive size and active
   single-only options before sign-in or lookup. Reject explicit severity or
   scope (even affected), details, withdrawn and transitive requests. Treat
   blank optional MCP strings as absent and false toggles as off.
   For a trailing @ require a version before parsing, since the scalar hint
   to omit @ would leave an invalid batch entry. Use `parsePackageSpec` and
   canonical registry inputs. Keep version spelling,
   scopes and vcpkg revisions. Leave exact matching to the service, including
   literal short releases, invalid ranges and registry normalization. Never
   expand a prefix. Preserve order and duplicates, each costs one lookup.
2. In core-internal add an optional `packageVulnerabilitiesBatch` service method
   like `packageSummaryBatch`, implemented by `PackageIntelligenceServiceImpl`.
   Generalize the name of its existing `requestPackageOverview` transport helper
   and reuse token refresh, headers, diagnostics, cancellation and HTTP mapping.
   Keep the distinct query and Zod decoder in a sibling service module. Export
   public client types through core and `@githits/mcp/client`. Update mock
   factories and server failure stubs. Forward the optional method explicitly
   in `src/container.ts` (`createLocalMcpClients`) and test through stdio.
   Existing injected single-only services
   still work for scalar calls and report unsupported batch calls explicitly.
3. Send one operation with `$targets: [PackageVulnerabilityTargetInput!]!`
   containing registry, name, version. Select assessment version, status,
   completeness, reasons, gaps, affected/unknown counts, upgrade paths and all
   findings with ID, status, completeness, score/type, malicious marker, source
   URL and publication publisher/URL. Select aliases for verbose or JSON,
   non-affecting counts and publication original IDs for JSON. Reuse
   `formatCompactCoverageGaps` with advisory IDs, reason, message, next step
   and retry time even in compact text. Include gap check in JSON. No single-report
   pagination, OSV reads or dependency queries.
   Match null assessments to GraphQL errors at
   `[packageVulnerabilitiesBatch, index, assessment]` using existing typed
   error mapping. Keep indexed failures local. Admission, shared read and
   transport errors fail the call. Reject missing or contradictory positions,
   wrong length, invalid paths, unexpected finding statuses and count mismatches
   as protocol errors. Never retry a mixed batch.
4. Share preparation and rendering in `packages/mcp/src/shared` via the internal
   CLI export, following `package-summary-batch.ts`. Hosts own exit/error
   signaling. Match [native output](../../crates/githits-tools/src/vulnerabilities/batch.rs)
   for successful rows with camelCase fields. Normalize status, reasons, gap enums and source
   publishers to lowercase across batch hosts. Use production TypeScript error
   codes for both MCP hosts and the npm CLI. For indexed native MCP lookup
   errors map NOT_FOUND and PACKAGE_NOT_FOUND to NOT_FOUND, VALIDATION_ERROR
   and UNSUPPORTED_REGISTRY to INVALID_ARGUMENT. Preserve VERSION_NOT_FOUND,
   TIMEOUT and RATE_LIMITED. Other indexed backend failures including
   UPSTREAM_ERROR map to BACKEND_ERROR. Retain original service details.
   Keep native CLI codes unchanged. Test equivalent failures including a
   misspelled package across both transports. JSON returns
   `{results:[{target,assessment}|{target,error,code,retryable,details}]}`
   with all evidence. Preserve the requested label and nullable inspected version.
   Text leads with complete/incomplete/failed counts, identifies each position,
   shows changed or unconfirmed versions, affected and unknown findings, malicious
   markers, distinct links, gaps and verified paths. Expand aliases and recovery
   with verbose. Sanitize and wrap prose for each host. Only a confirmed, complete
   non-affecting result with no gaps or findings can say no known direct issues.
   Keep positive evidence on partial assessments. Use native completeness rules
   including per-finding completeness. Preserve version alternatives and generate
   a single-target retry via `withVersionRefRecovery`, retaining output options.
   Fix `replaceTarget` in the shared recovery helper to match and replace the
   full vcpkg package version including #revision before splitting Git fragments.
   Test #9 to #2 recovery in both syntaxes and preserve Git fragment behavior.
5. CLI writes ordered results to stdout and exits 1 for any failed position,
   including all failed. Incomplete evidence alone is a successful lookup.
   MCP preserves results, marking all-failed batches and call failures as
   errors, mixed batches as success. Keep mapped call errors and cancellation.
   In Rust adapt the MCP input in `crates/githits/src/vulnerabilities.rs` and
   dispatch in `mcp.rs` to reuse `VulnerabilityBatchQuery` and its renderers.
   Carry failed/total like native `pkg_info` since the single report wrapper
   treats every rendered string as success. Supply MCP retry syntax. Keep native
   CLI and single MCP progress behavior intact.
6. Author schema and batch discovery in `tools/package-vulnerabilities.ts`,
   preserve first-sentence routing and annotations. Regenerate the shared Rust
   contract with `bun run plugins:generate`, inspect and run `bun run plugins:check`.
   Update CLI help, README, cli-commands, tools, mcp-cli-parity, rust-workspace
   and package-vulnerability-assessments docs. Add one new minor fragment for
   both packages, leaving the native-only fragment intact.

### Acceptance

- Bun service tests assert one request, exact variables and per-mode fields,
  indexed versus global errors, malformed replies and abort propagation.
  Small inline fixtures suffice. Compare single and batch direct evidence on
  the same pins. Test mixed npm/PyPI, scoped names, Go, vcpkg revisions,
  duplicate positions at 30, 31 rejected, exact short versions and invalid pins.
- CLI subprocess and MCP wire tests prove validation before access, scalar
  compatibility, one-item list shape, mixed/all failures, retry of only the
  failed pin, unknown and unsupported zero counts, unconfirmed versions,
  narrow text, full JSON and parity across hosts. Check first sentence and
  first 80 characters, catalog and native schema tests. Exercise real rendered
  output before changing text.
- Run `bun test`, `bun run build`, `bun run validate:packages` outside workspace
  alias resolution, `bun run smoke:cli` and `bun run smoke:mcp` including an authenticated dev batch on each.
  Run descriptor-only and targeted `bun run agent:e2e` with a multi-pin task
  and single filter control. Inspect actual calls, answers, metrics and isolation.
  Run repository Rust format, Clippy, nextest, deny and release checks.
  Record results on the PR. After clean review transfer durable requirements
  to implementation docs and retire this plan in the final implementation push.

## 2. Make the feature available in production

Outcome: released npm CLI and hosted MCP both serve batches. Depends on step 1,
approved releases, hosted dependency adoption and approved deployment. The live
schema and deployed versions are operational checks at release time. No further
product decisions. Verify the target endpoint supports the operation before
publishing. During release preparation update `skills/githits-package/SKILL.md`
and its `references/package.md` with versioned batch examples, regenerate and
check plugin copies. Follow the release process and update the hosted dependency and
lockfile without duplicating tool logic. Verify the installed CLI, hosted
`tools/list`, a mixed batch retaining good results and a scalar control.
Record evidence on the owning PRs. If adoption fails, revert the host pin
to the previous working release and use the prior CLI version while correcting
the release. Merge, publishing and deployment require separate approvals.
