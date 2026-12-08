# One package info JSON contract and actionable text

## Outcome

Implement the approved follow-up in draft CLI PR #595. Positional CLI `pkg info`
and MCP `pkg_info` with `target` use the same JSON result envelope as repeated
`--package` and `targets`. Preserve standalone text layout, command syntax,
exit and MCP error status conventions, and exact `pkg changelog` behavior.
Batch text labels each resolved release once, shows the observed registry latest,
and explains incomplete advisory assessments with the available checks and next
steps. The package info invocation still uses one GraphQL operation.

## Evidence and dependencies

- Published githits 0.43.0 exposes a flat single JSON object. The initial PR's
  seven CLI comparisons and stdio MCP comparison were identical against that
  release. The user approved migration to `results[0].info` for the one-target
  case. CLI lookup failures keep exit 1 and move to `results` on stdout.
- The approved scope is this CLI and its companion MCP tool. Existing backend
  `PackageInfoSecurity.coverageGaps` owns failed checks and next steps. A dev
  probe with always-selected `latestVersion` and `coverageGaps { check reason
  message nextStep }` returned the requested Express and TensorFlow releases in
  compact mode and all 30 ordered releases in detailed mode. The larger
  document passed the server's 500-point limit.
- For TensorFlow 2.22.0, dev reported a missing publisher range and two failed
  repository ancestry checks. `pkg vulns pypi:tensorflow@2.22.0 --scope unknown`
  locates OSV-2021-449. MCP already supports `advisory_scope: "unknown"`.
  The overview can supply actionable evidence and an exact follow-up with the
  existing API. It does not need to fetch extra advisory pages.
- External custom MCP service providers can still supply only `packageSummary`
  because batch support is optional. Preserve their ability to handle a
  positional JSON lookup and map a typed lookup miss to its one result.
- Existing release history uses a minor bump for explicitly breaking pre-1.0
  behavior. Record the approved migration in a separate changed fragment for
  both public artifacts. No open product decisions or new infrastructure.

## Client increment

1. Keep the two package info GraphQL roots by ownership. The core service owns
   transport, ordered decoding and security coverage data. Text for the original
   single form still uses the single root. All JSON on the concrete client uses
   `packageInfoBatch`, including a one-target call; injected single-only services
   retain their original capability with a one-result envelope. Keep request-
   wide auth/flow/argument errors under the existing error envelope, and typed
   item failures under `results`. For the batch query, always select registry
   latest and retain the qualified fragments. Select coverage gaps in both
   queries, including `retryAt` for scheduled checks. Re-qualify the detailed
   30-position document with that field. The revised dev query returned all
   30 releases and the compact query returned both requested releases.
2. The shared formatter owns one numbered success heading with registry, package
   and resolved release. Include the observed latest version in each batch
   section when available. It owns deduplicating coverage gap prose and showing
   the evidence next steps. With unresolved advisory findings, include a
   surface-native follow-up pinned to the resolved release and unknown scope
   when `unknownVulnerabilityCount` is positive. Render scheduled retry times
   directly from the backend and test gaps with zero unresolved findings.
   Machine output retains the typed coverage gap list under vulnerabilities.
   A registry pointer or a coverage check can legitimately be missing.
3. Update public package skill and tool descriptions, the registry provenance
   smoke, ecosystem audit, and CLI/MCP test consumers. Regenerate plugin assets. Verify one
   JSON operation for either input form, single success and lookup failure on
   CLI/MCP, unchanged regular standalone text, indexed headings, registry latest,
   sanitized coverage details and native follow-up, and 30/31 target boundary.
   Run focused and full tests, build, standard and feature built smoke, and an
   authenticated replay of the user's Express and TensorFlow example. Repeat
   the narrow descriptor eval because it may consume the changed output. Retire
   this plan after clean review and push the PR once with the final delta.
