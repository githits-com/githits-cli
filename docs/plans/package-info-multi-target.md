# Ordered package overviews in one request

## Outcome

`githits pkg info` and MCP `pkg_info` can inspect 1–30 targets together. Each
position can select a default, exact release, or supported prefix. Keep the
positional CLI and MCP `target` forms and the exact `pkg changelog` path intact.

## Evidence and dependencies

- CLI main includes #585. Its package summary parser, normalization, rendering,
  partial-metadata status and recovery are the compatibility baseline.
- CLI upgrade review uses either a single positional spec or repeatable
  `--package`. The CLI batch form is `pkg info --package SPEC [--package SPEC ...]` and
  always returns the batch envelope, even for one flag. MCP upgrade review uses
  a mutually exclusive array for batch mode.
  Package info already has a compact string target, so the array will be
  `targets` of the same strings. An empty array is equivalent to omission.
  Reject blank entries in an active batch so positions are never silently lost.
- Backend #4662 owns ordering, release selection, admission and usage. Its
  qualified `test/fixtures/package_info_batch_cli.graphql` at
  `f0ab0403db3f320c7453d45a674642bba066e8f7` is the query contract in both
  modes. Its detailed 30-target execution meets the 500-point limit. A mixed
  production call demonstrated a typed item error and preserved duplicates.
  The existing 120-second client transport deadline covers the 25-second evidence
  budget. Preserve caller cancellation and standard rejected-auth refresh.
- The backend contract identifies item failures under `[packageInfoBatch, i,
  info]` and nullable evidence errors below it. The exact notes `NOT_FOUND`
  case has occurred in dev and production with the selected release intact.

Hosted adoption assumes deployment includes the verified schema and uses the
concrete package intelligence client. Preserve source compatibility for injected
MCP services by making the new batch method optional on the public interface.
The concrete service implements it and the handler reports a configuration error
if a custom host supplies only the old interface. No open product decisions.

## Client increment

1. Core package intelligence owns the operation and validation of ordered wire
   results. Share overview normalization and auth/transport with the existing
   single operation. Keep the qualified query structure and selection set. Make
   any unscoped GraphQL error follow the existing whole-request path. Authentication,
   access and client compatibility errors likewise stay global. The backend
   emits selector validation errors at the target position, so keep scoped
   validation there. Null `info` and its errors fail that item. An error below
   valid `info` is nullable evidence per GraphQL null propagation. Report it
   with a sanitized field path and code. Established metadata throttles use
   the existing per-field properties inside `info`; no error appears twice.
   Other field failures are in `fieldErrors`, rendered as readable field
   notices in text. Require a strict result count and release identity.
   Cover scoped validation, scoped access and unscoped errors independently.
   The compact qualified batch omits the detailed registry pointer and
   release-license provenance; detailed mode fetches them for all items.
2. The package summary shared MCP/CLI code owns target parsing and the result
   envelope, with adapters owning surface-specific syntax and status. Reuse the
   existing per-release JSON payload and formatter. Batch JSON has a `results`
   array with `target` and either `info` with optional `fieldErrors`, or the
   fields of a mapped error. Use focused per-target retry suggestions. CLI
   prints the full batch and exits 1 for any failed item or throttled metadata.
   Other nullable field errors, including missing exact notes, remain visible
   and follow existing CLI success semantics. MCP sets `isError` when all
   targets fail. Global errors retain legacy envelopes. A shared client cap
   rejects empty or oversized batches before GraphQL. Empty MCP `targets` is
   equivalent to omission. In-handler validation requires exactly one input
   form on both surfaces. Supplied non-string MCP values still fail schema
   validation. CLI help shows optional `[spec]` and a repeatable `--package`
   example.
3. Verify with focused input, transport, error-mapping, formatter and adapter
   tests. Exercise built Node CLI and MCP using an isolated loopback GraphQL
   fixture exposed as `smoke:pkg-info-batch` and run in built-smoke CI to assert the old output, one request, order, duplicates, 30 and 31
   positions, mixed and all-failed status, and optional-error retention. Run the
   normal CLI/MCP smoke scripts and a targeted package-info descriptor eval on
   dev using the existing authenticated helper. Update CLI/MCP contract docs
   and declare a minor impact for both public artifacts in the release fragment.
   Keep operational evidence in the PR and remove this plan after clean review,
   before the final push.
