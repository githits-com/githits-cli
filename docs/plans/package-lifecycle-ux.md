# Package lifecycle in CLI and MCP

## Outcome and boundaries

Users can see security support for the selected release and tell whether an
upgrade leaves an unsupported line. A complete report with zero matching
advisories can still warrant an EOL warning. Preserve advisory completeness,
filters, counts, upgrade evidence, existing failure exits and MCP error behavior.
No new flag, risk score, runtime detection, lookup, support calendar or client clock.
No new repository command. PkgSeer owns reviewed identity, dates, source precedence
and freshness. Use only its admitted release or snapshot. Never infer Node.js use
from an npm package, repository association, branch or SHA.

Assume the existing CLI/MCP output contract and one-operation info batch remain
required. Dependencies are the PkgSeer schema from
[#5172](https://github.com/githits-com/pkgseer-backend/pull/5172),
the [public API projection for Rust](https://github.com/githits-com/githits-public-api/pull/200) and the existing shared service providers.
No open product decision. Native integration depends on the public API rollout. No merge, release or deployment is part of implementation.

## Evidence and contracts

The pre-integration baseline at CLI main 7f19249 used dev GraphQL through the configured OSS endpoint.

- Django 4.2.1 and 4.2.30 have security end 2026-04-07. The latter at critical
  severity has zero affected and complete coverage. Django 5.2.1 has support
  ending 2028-04-30. Its source is an aggregator, endoflife.date.
- Official nodejs/node tags v20.19.0 and v24.0.0 carry publisher evidence at
  repositoryVulnerabilities.upstreamSupport, ending 2026-04-30 and 2028-04-30
  respectively. Both assessments are incomplete. npm:node@20.19.0 is unmapped.
- [PkgSeer scoped pricing](https://github.com/githits-com/pkgseer-backend/pull/5192)
  admits all 30 positions including duplicates for info and upgrade reviews.
  Preserve the shared deadline and one-operation info batch.
- Baseline dev REST exposes native info and review lifecycle only. Direct vulnerability
  fields=lifecycle is rejected and batch assessments omit lifecycle.

Use one transport-neutral lifecycle type and selection in core-internal's
package-lifecycle.ts. Extend the existing open-string native schema with optional
nullable upstreamSupport containing product, line, version, scope, status,
nullable endsOn, stale, securityEvidence[{source, observedAt, endsOn, authority,
method}] and gaps[{source, reason}]. Follow actual schema nullability.
The existing injected package service owns I/O. Shared MCP response helpers own
pure lean JSON projection and width-aware, sanitized ASCII-authored text for
both clients. Reuse the extracted package-lifecycle-response.ts helpers in each surface. Preserve native scope, publisher warning deduplication,
reason bounds, replacement and content safety. No internal checks in output.

In JSON keep the selected support object, including evidence, unresolved dates,
stale=false and gaps, even for supported lines. Omit absent support and empty
lifecycle. Keep existing compatibility fields. No duplicate warning strings.
Compact text needs the product, line, status, date, freshness and short source
attribution, including observation date for stale claims. Verbose adds scope,
exact source, authority, method, dates, competing claims and gaps. Select fields
used by each mode (including structured consumers) and no unrelated milestones.
Keep null, failed and unmapped selections distinct from affirmative status.

## 1. Direct package vulnerability reports

The npm CLI and MCP share [selected release lifecycle output](../implementation/package-vulnerability-assessments.md#selected-release-lifecycle).
Reports preserve registry warnings, upstream support evidence and advisory
coverage independently, including filtered zero results. Package errors retain
the confirmed withdrawal reason.

## 2. Package info and upgrade review

The npm CLI and MCP share [selected release overviews](../implementation/mcp-cli-parity.md#pkg_info)
and [current and target support](../implementation/pkg-upgrade-review.md#release-support).
The 30-position limit is unchanged.

## 3. Complete parity as dependent surfaces become available

TypeScript batches now use the same release evidence as direct reports.
The widest selection succeeded on dev for 30 positions.

Outcome: the native client reads the same evidence through REST. Assume
public API parity without direct GraphQL from Rust. Depends on gateway
work. [Gateway PR #200](https://github.com/githits-com/githits-public-api/pull/200)
proposes selected_version.lifecycle for info, lifecycle for direct vulnerability
and review requests, and assessment.lifecycle on batch results. Confirm final
selectors and rollout on dev before native integration. Replace the native
`deprecation unknown` placeholder with the same mapped schedule gap handling
as TypeScript, preserving missing security assessments. Update the shared
`pkg_info` and `pkg_upgrade_review` tool descriptions to advertise upstream
support with native parity. Rust reads the generated MCP catalog too, so
advertising the capability now would promise output absent from native clients.
Regenerate the contract and run descriptor evaluations then. Reorient against main before detailing each independent path.

## Delivery and retirement

Check schema availability before releasing each consumer. Older GraphQL servers
reject unknown fields at validation. Keep protocol mismatch reporting and avoid
speculative retries. Older injected providers can omit optional data. Roll back
a client by restoring its prior selection and formatter. Hosted MCP needs a
package update and deployment outside this repository. Reassess after each
merge, replace finished steps with links to durable docs, and remove this plan
after the last clean review with any genuinely outstanding work in the backlog.
