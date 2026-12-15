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
No open product decision. Deployment availability and later query budgets are
external gates. No merge, release or deployment is part of implementation.

## Evidence and contracts

At CLI main 7f19249, dev GraphQL through the configured OSS endpoint returns:

- Django 4.2.1 and 4.2.30 have security end 2026-04-07. The latter at critical
  severity has zero affected and complete coverage. Django 5.2.1 has support
  ending 2028-04-30. Its source is an aggregator, endoflife.date.
- Official nodejs/node tags v20.19.0 and v24.0.0 carry publisher evidence at
  repositoryVulnerabilities.upstreamSupport, ending 2026-04-30 and 2028-04-30
  respectively. Both assessments are incomplete. npm:node@20.19.0 is unmapped.
- Extended single vulnerability queries work in compact, verbose and details
  modes and review selections work in text, JSON and triage. The full Django
  range previously failed the independent changelog consistency check.
  At 30 upgrades the baseline succeeds. With lifecycle, triage fits but detailed
  text costs 539 and JSON 556 against 500. Upgrade complexity is 20 plus five
  per package plus child selections. Both depend on [scoped pricing](https://github.com/githits-com/pkgseer-backend/pull/5192).
- The existing 30-target info query succeeds. Adding full support costs 546
  (text), 543 (compact JSON), 549 (verbose) against 500. Even three fields
  cost 510 in verbose. Full verbose passes at 27 and fails at 28. PkgSeer's
  PackageBatch.complexity scales child selections by target count. Preserve
  all 30 positions including duplicates and the shared deadline.
- Dev REST exposes native info and review lifecycle only. Direct vulnerability
  fields=lifecycle is rejected and batch assessments omit lifecycle.

Use one transport-neutral lifecycle type and selection in core-internal's
package-lifecycle.ts. Extend the existing open-string native schema with optional
nullable upstreamSupport containing product, line, version, scope, status,
nullable endsOn, stale, securityEvidence[{source, observedAt, endsOn, authority,
method}] and gaps[{source, reason}]. Follow actual schema nullability.
The existing injected package service owns I/O. Shared MCP response helpers own
pure lean JSON projection and width-aware, sanitized ASCII-authored text for
both clients. Extract the existing info lifecycle helpers rather than duplicating
them in command handlers. Preserve native scope, publisher warning deduplication,
reason bounds, replacement and content safety. No internal checks in output.

In JSON keep the selected support object, including evidence, unresolved dates,
stale=false and gaps, even for supported lines. Omit absent support and empty
lifecycle. Keep existing compatibility fields. No duplicate warning strings.
Compact text needs the product, line, status, date, freshness and short source
attribution, including observation date for stale claims. Verbose adds scope,
exact source, authority, method, dates, competing claims and gaps. Select fields
used by each mode (including structured consumers) and no unrelated milestones.
Keep null, failed and unmapped selections distinct from affirmative status.

## 1. Warn in direct package vulnerability reports

Outcome: published TypeScript CLI and shared MCP responses carry lifecycle on
the selected vulnerability report. Assume deployed
GraphQL follows the verified dev schema. No product unknowns. Depends on the
existing direct GraphQL transport, independent of REST and batch changes.

1. In package-vulnerability-report.ts select lifecycle only on the first list
   request of the accepted report attempt. Carry it through normalization and
   VulnerabilityReport to top-level lifecycle beside summary. No reads on
   evidence continuations, transitive graph requests or individual advisory rows.
   Leave unrelated transport, pagination and field errors intact.
2. In package-vulnerabilities-response.ts present the summary, coverage and
   warning before lengthy rows, including the zero-row return. For fresh
   END_OF_LIFE with resolved date say whose security support ended, when and
   that upstream fixes may no longer arrive. Never infer safety or change
   classification. Normally supported and
   unmapped cases stay quiet in default security text. Show stale dates as
   last reported with observation date even with zero findings. Warn about
   stale EOL as a previous report, explicitly saying current status is
   unconfirmed. Show conflicting claims as disputed in default text. Show
   UNKNOWN and stale non-EOL in verbose only unless comparing against EOL. No definitive warning from these states,
   missing dates or unfamiliar statuses. Independent gaps do not cancel a
   fresh resolved claim. Preserve advisory gaps separately.
3. Render native findings once with their own labels. Preserve registry_withdrawn
   from PACKAGE_NOT_FOUND extensions through the target error and shared mapper
   as details.reason with existing NOT_FOUND behavior. Allow only this exact
   reason on that code. Keep the backend withdrawal explanation once.
   Scope is the package mapper, not the separate code navigation mapper.
   No security-removal claim.
4. Verify with focused bun tests using existing mock factories and small synthetic
   fixtures (about a dozen status/transition cases, no stored live reports).
   Assert wire selections, response paths, CLI/MCP parity, 40/60/80 columns,
   color independence, malicious prose sanitization, incomplete and filtered
   empty results including stale EOL, multi-page, unknown and withdrawal cases.
   Exercise real dev Django and unmapped controls,
   CLI/MCP smoke, build and targeted agent:e2e filter workload.
   Update help, docs/implementation CLI commands, tools, parity, vulnerability
   docs, smoke assertions and a changes fragment for both packages.
   Keep descriptor scope stable unless an existing claim becomes incorrect.

Accept when both output modes preserve evidence and exits, a filtered empty
report warns once, withdrawal stays distinct from a generic miss,
and normal supported/unmapped reports gain no default support noise. Bound
implementation to the shared selection, projection and command integration.

## 2. Show support in package info

Outcome: show line, end date and short source near the selected identity even
when supported. Keep unmapped cases quiet. Explain mapped uncertainty and show
native facts separately. Assume one operation with no evidence loss. Depends
on PkgSeer admitting the complete 30-target info selection. Unknown until its scoped
budget change is verified on dev. Check overlap with license PR #592.
This and upgrade review can land independently in either order.

Extend both overview and packageInfoBatch.info.selectedVersion.lifecycle
selections. Reuse the shared projection in package-summary-response.ts and
results[].info.lifecycle. Preserve standalone provider compatibility, fieldErrors,
failed positions and throttling. Update support-only smoke invariants and help.
Accept after mixed default/explicit and duplicate 30-target compact text, JSON
and verbose requests fit, unchanged native warnings and partial results survive,
and the existing built package-info batch smoke and parity tests pass.
Do not split, retry, hide fields on large batches or lower the public limit.

## 3. Compare current and target security support

Outcome: users can tell when a target remains unsupported. Assume unchanged
30-upgrade limits. Depends on admission of the full review query, independent
of the info pricing rule. Blocked until the revised query budget is verified on dev. No open
product decision.

In package-intelligence-service.ts select reviews[].lifecycle.{current,target}
for all initial review modes including triage, never statement continuations.
Preserve nullable roots/sides. Carry through the Zod decoders and explicit
review mapping. Leave unrelated transport, pagination and field errors intact.
In package-upgrade-review-response.ts place support by the release identity
before long security detail and in compact batch triage. Include the other
side's support or say unconfirmed. Warn about an EOL target even when current
is supported. Collapse both EOL sides into one warning. Avoid repeating it in
verbose batch details. Prefer native specificity over coarse legacy
deprecation in detailed and triage text, preserving independent publisher
advice and legacy-only evidence. Keep skipped registry latest explanations
about the skipped version. Keep upgrade unknownDetails.code and explain
withdrawal once. Preserve unresolved endsOn through both stripNullProperties
paths. Test transitions in text, JSON, triage and verbose batches. Accept when
30 upgrades fit every view, the target cannot be confused with current, and
both sides retain independent coverage. Update upgrade docs, smoke, help and
run the targeted upgrade agent workload.

## 4. Complete parity as dependent surfaces become available

Outcome: the planned TypeScript vulnerability batch (#768) uses
packageVulnerabilitiesBatch[].assessment.lifecycle and the native client reads
the same evidence through REST. Assume public API parity without direct GraphQL
from Rust. Dependencies are the batch implementation and public API gateway
work. Actual selectors, rollout and landing order remain unknown until those
contracts settle. Reorient against main before detailing each independent path.

## Delivery and retirement

Check schema availability before releasing each consumer. Older GraphQL servers
reject unknown fields at validation. Keep protocol mismatch reporting and avoid
speculative retries. Older injected providers can omit optional data. Roll back
a client by restoring its prior selection and formatter. Hosted MCP needs a
package update and deployment outside this repository. Reassess after each
merge, replace finished steps with links to durable docs, and remove this plan
after the last clean review with any genuinely outstanding work in the backlog.
